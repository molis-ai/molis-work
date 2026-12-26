import { randomUUID } from "node:crypto";
import type {
  AcceptanceCheck,
  AcceptanceDecisionOrigin,
  AcceptanceEvidenceRef,
  AcceptanceHistoryEntry,
  AcceptancePersonDecision,
  AcceptanceRequirementState,
  AcceptanceSubject,
  AcceptanceView,
} from "@molis-ai/molis-work-contracts/modules/acceptance";
import { compareCodeUnits } from "@molis-ai/molis-work-contracts/platform/json";
import { rollbackPreservingError, type SqliteBaselineDatabase } from "@molis-ai/molis-work-storage";

// ── state.ts ──

/** The rows of one subject, as the store keeps them (requirements and deliveries in this library's order; checks and decisions by clock). */
export interface RequirementRow { seq: number; requirement_id: string; version: number; statement: string; expected: string | null; part: string | null; requires_person: boolean; withdrawn: boolean; position: number; by_person: boolean; created_at: string }
export interface DeliveryRow { round: number; version: string; summary: string | null; touches: string[] | null; made_in_session: string | null; made_in_run: string | null; delivered_at: string }
export interface CheckRow extends AcceptanceCheck { check_id: string; clock: number; requirement_id: string; round: number }
export interface DecisionRow extends AcceptancePersonDecision { clock: number; requirement_id: string; stands_round: number; origin_ref: string }
export interface EvidenceRow { evidence_id: string; requirement_id: string; requirement_version: number; round: number; version_uuid: string; title: string; withdrawn: boolean; recorded_at: string }
export interface SubjectRows { requirements: RequirementRow[]; deliveries: DeliveryRow[]; checks: CheckRow[]; decisions: DecisionRow[]; evidence: EvidenceRow[] }
/** What the person has beside this version of a requirement now. */
export const attachedTo = (rows: readonly EvidenceRow[], requirement: Pick<RequirementRow, "requirement_id" | "version">): EvidenceRow[] => {
  const off = new Set(rows.filter(row => row.withdrawn).map(row => row.evidence_id));
  return rows.filter(row => !off.has(row.evidence_id) && row.requirement_id === requirement.requirement_id && row.requirement_version === requirement.version);
};
/** Whether this library holds the trusted-decision record a decision stands on; the Host answers it from the project approvals (§10.5). */
export type DecisionVoucher = (decisionId: string) => boolean;

const touched = (delivery: DeliveryRow, id: string) => delivery.touches === null || delivery.touches.includes(id);

/** The order every device gives checks and decisions of one subject: the subject's logical clock, ties broken by id (§10.5). */
const byClock = <T extends { clock: number }>(id: (row: T) => string) => (a: T, b: T) => a.clock - b.clock || compareCodeUnits(id(a), id(b));
const checkOrder = byClock<CheckRow>(row => row.check_id);
const decisionOrder = byClock<DecisionRow>(row => `${row.decision_id}\u0000${row.requirement_id}`);

/** The requirements that stand now: each one's latest row, without the withdrawn, in the order they were last listed. */
export function currentRequirements(rows: readonly RequirementRow[]): RequirementRow[] {
  const latest = new Map<string, RequirementRow>();
  for (const row of rows) latest.set(row.requirement_id, row);
  return [...latest.values()].filter(row => !row.withdrawn).sort((a, b) => a.position - b.position || a.seq - b.seq);
}

/**
 * The delivery a requirement's state is about: the last one that touched it, and the current one for a requirement no delivery
 * names (it was written after them, and is judged against what is there now). Null before anything is delivered.
 */
export function standsOn(deliveries: readonly DeliveryRow[], id: string): DeliveryRow | null {
  for (let index = deliveries.length - 1; index >= 0; index -= 1) if (touched(deliveries[index]!, id)) return deliveries[index]!;
  return deliveries.at(-1) ?? null;
}

const check = (row: CheckRow): AcceptanceCheck => ({ kind: row.kind, verdict: row.verdict, gap: row.gap, requirement_version: row.requirement_version,
  checked_version: row.checked_version, method: row.method, observed: row.observed, evidence: row.evidence as AcceptanceEvidenceRef[], reported_by: row.reported_by, reported_at: row.reported_at });
const decision = (row: DecisionRow): AcceptancePersonDecision => ({ decision_id: row.decision_id, origin: row.origin, decision: row.decision, note: row.note, requirement_version: row.requirement_version,
  version: row.version, actor_id: row.actor_id, decided_at: row.decided_at });
const passes = (item: AcceptanceCheck | null) => item?.verdict === "supports" && item.gap === null;

/**
 * What stands for each requirement right now, worked out from the logs and from nothing else (PWA-144～146, D-35):
 * - a check counts when it was made for this version of the requirement, against the delivery the requirement stands on, with
 *   `verdict === "supports"` and no factual evidence gap (`gap === null`); no platform tier downgrades a truthful report;
 * - evidence of another version or object, missing or unreadable cited evidence and a failed cited command are recorded as gaps;
 * - the person's decision counts only for this version of the requirement on that delivery, so a later delivery that touches the
 *   requirement, or a change of the requirement, puts it back to undecided and leaves every other requirement as it was; so does a
 *   `contradicts` check later than the decision on the same delivery (user 2026-11-05, adopted for every subject 2026-11-18);
 * - a decision made through the trusted-decision entry counts only where its record is in this library (`vouched`): one synced from
 *   another device before its record arrived waits;
 * - a requirement that needs the person is satisfied only by the person; one that does not is satisfied by a passing check or by
 *   the person, and never while the person has returned it. Nothing here reads whether a run finished;
 * - what the person put beside a requirement is listed with it and changes none of the above (user, 2026-12-23).
 */
export function acceptanceView(subject: AcceptanceSubject, rows: SubjectRows, vouched: DecisionVoucher = () => true): AcceptanceView {
  const current = rows.deliveries.at(-1) ?? null;
  const checks = [...rows.checks].sort(checkOrder), decisions = [...rows.decisions].sort(decisionOrder);
  const requirements = currentRequirements(rows.requirements).map((row): AcceptanceRequirementState => {
    const stands = standsOn(rows.deliveries, row.requirement_id);
    const mine = checks.filter(item => item.requirement_id === row.requirement_id);
    const live = stands ? mine.filter(item => item.requirement_version === row.version && item.round >= stands.round) : [];
    const onTarget = (item: CheckRow) => stands !== null && item.checked_version === stands.version && item.gap !== "wrong_object" && item.gap !== "evidence_stale";
    const relevant = live.filter(onTarget);
    const relevantLatest = (kind: AcceptanceCheck["kind"]) => relevant.filter(item => item.kind === kind).at(-1) ?? null;
    const contradicted = [relevantLatest("engineering"), relevantLatest("hands_on")].some(item => item?.verdict === "contradicts");
    const verified = !contradicted && [relevantLatest("engineering"), relevantLatest("hands_on")].some(passes);
    const display = (kind: AcceptanceCheck["kind"]) => {
      const rel = relevantLatest(kind);
      if (verified || contradicted || (rel && (passes(rel) || rel.verdict === "contradicts"))) return rel;
      return live.filter(item => item.kind === kind).at(-1) ?? null;
    };
    const engineering = display("engineering"), handsOn = display("hands_on"), last = live.at(-1) ?? null;
    const made = stands ? decisions.filter(item => item.requirement_id === row.requirement_id && item.requirement_version === row.version && item.stands_round === stands.round).at(-1) ?? null : null;
    const awaiting = made !== null && made.origin === "trusted_decision" && !vouched(made.decision_id);
    // Only a human acceptance can be overturned by a later contradicting check; a human rejection (`returned`) can never be erased by actor checks.
    const overturned = made !== null && made.decision === "accepted" && relevant.some(item => item.verdict === "contradicts" && item.clock > made.clock);
    const decided = made && !awaiting && !overturned ? made : null;
    const person: AcceptanceRequirementState["person"] = decided ? decided.decision
      // Without a passing check, or after a human acceptance on this delivery was overturned by a contradicting check,
      // the requirement waits for a fresh human decision and cannot be auto-restored by later actor checks.
      : row.requires_person || overturned || (stands !== null && !verified) ? "pending" : "not_needed";
    const earlier = mine.length > live.length || decisions.some(item => item.requirement_id === row.requirement_id && item !== decided);
    const gap: AcceptanceRequirementState["gap"] = !stands || verified ? null : contradicted ? "contradicted" : last ? last.gap : mine.length ? "evidence_stale" : "evidence_missing";
    const history: AcceptanceHistoryEntry[] = [
      ...rows.requirements.filter(item => item.requirement_id === row.requirement_id && !item.withdrawn).map((item): AcceptanceHistoryEntry => ({ type: "requirement", at: item.created_at, requirement_version: item.version, statement: item.statement, by_person: item.by_person })),
      ...rows.deliveries.map((item): AcceptanceHistoryEntry => ({ type: "delivery", at: item.delivered_at, version: item.version, round: item.round, touched: touched(item, row.requirement_id) })),
      ...mine.map((item): AcceptanceHistoryEntry => ({ type: "check", at: item.reported_at, ...check(item) })),
      ...rows.evidence.filter((item, index, all) => item.requirement_id === row.requirement_id && !(item.withdrawn && all.slice(0, index).some(one => one.withdrawn && one.evidence_id === item.evidence_id))).map((item): AcceptanceHistoryEntry => ({ type: "evidence", at: item.recorded_at, evidence_id: item.evidence_id, version_uuid: item.version_uuid, title: item.title, withdrawn: item.withdrawn })),
      ...decisions.filter(item => item.requirement_id === row.requirement_id).map((item): AcceptanceHistoryEntry => ({ type: "decision", at: item.decided_at, ...decision(item) })),
    ].map((entry, index) => ({ entry, index })).sort((a, b) => compareCodeUnits(a.entry.at, b.entry.at) || a.index - b.index).map(item => item.entry);
    return { id: row.requirement_id, version: row.version, statement: row.statement, expected: row.expected, part: row.part, requires_person: row.requires_person,
      stands_on: stands?.version ?? null, carried: stands !== null && current !== null && stands.round !== current.round,
      recheck: decided?.decision === "returned" ? "returned" : stands && !live.length && !decided && row.version > 1 && earlier ? "requirement_changed" : null,
      check: engineering ? check(engineering) : null, hands_on: handsOn ? check(handsOn) : null,
      attached: attachedTo(rows.evidence, row).map(({ evidence_id, version_uuid, title, recorded_at, round }) => ({ evidence_id, version_uuid, title, attached_at: recorded_at, earlier: stands !== null && round < stands.round })), verified, gap, person, decision: decided ? decision(decided) : null,
      awaiting_voucher: awaiting, satisfied: person === "accepted" || (!row.requires_person && !overturned && verified && person !== "returned"), history };
  });
  const count = (test: (item: AcceptanceRequirementState) => boolean) => requirements.filter(test).length;
  const asked = rows.requirements.at(-1);
  return { subject, version: current?.version ?? null, round: current?.round ?? 0, requirements, asked: asked ? { at: asked.created_at, by_person: asked.by_person } : null,
    counts: { total: requirements.length, verified: count(item => item.verified), needs_person: count(item => item.person !== "not_needed"), accepted: count(item => item.person === "accepted"), satisfied: count(item => item.satisfied) },
    complete: requirements.length > 0 && requirements.every(item => item.satisfied),
    changes: current && current.round > 1 ? { summary: current.summary, touched: requirements.filter(item => touched(current, item.id)).map(item => item.id) } : null };
}

// ── store.ts ──

type Row = Record<string, unknown>;
const text = (value: unknown) => (typeof value === "string" ? value : null);

type TransactionalDatabase = SqliteBaselineDatabase & {
  transaction?<T>(operation: () => T): (() => T) & { immediate(): T };
  readonly isOpen?: boolean;
  readonly isTransaction?: boolean;
};

/** The acceptance tables of one project library. It appends and reads; what the rows mean is in `acceptanceView` and `index.ts`. */
export class AcceptanceStore {
  private depth = 0;
  constructor(readonly db: SqliteBaselineDatabase, readonly projectId: string) {}

  /**
   * One write: everything in `work` is saved, or nothing is. Uses `BEGIN IMMEDIATE` (auto-nesting via SAVEPOINT inside an outer
   * transaction on a `ProjectConnection`) when the connection supports it, and falls back to SAVEPOINT on bare connections.
   */
  write<T>(work: () => T): T {
    const transactional = this.db as TransactionalDatabase;
    if (typeof transactional.transaction === "function") return transactional.transaction(work).immediate();
    const name = `acceptance_write_${this.depth}`;
    this.db.exec(`SAVEPOINT ${name}`);
    this.depth += 1;
    try {
      const result = work();
      this.db.exec(`RELEASE ${name}`);
      return result;
    } catch (error) {
      rollbackPreservingError(error, () => {
        if (transactional.isOpen === false || transactional.isTransaction === false) return;
        this.db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`);
      });
      throw error;
    } finally {
      this.depth -= 1;
    }
  }

  subjectNo(subject: AcceptanceSubject, create: { at: string } | null): number | null {
    const key = [this.projectId, subject.provider_id, subject.subject.kind, subject.subject.id];
    const found = this.db.prepare("SELECT subject_no FROM acceptance_subjects WHERE project_id = ? AND provider_id = ? AND subject_kind = ? AND subject_id = ?").get(...key) as Row | undefined;
    if (found) return Number(found.subject_no);
    if (!create) return null;
    this.db.prepare("INSERT INTO acceptance_subjects (project_id, provider_id, subject_kind, subject_id, created_at) VALUES (?, ?, ?, ?, ?)").run(...key, create.at);
    return Number((this.db.prepare("SELECT subject_no FROM acceptance_subjects WHERE project_id = ? AND provider_id = ? AND subject_kind = ? AND subject_id = ?").get(...key) as Row).subject_no);
  }

  rows(subjectNo: number): SubjectRows {
    const all = (table: string, order: string) => this.db.prepare(`SELECT * FROM acceptance_${table} WHERE subject_no = ? ORDER BY ${order}`).all(subjectNo) as Row[];
    return {
      requirements: all("requirements", "seq").map((row): RequirementRow => ({ seq: Number(row.seq), requirement_id: String(row.requirement_id), version: Number(row.version), statement: String(row.statement), expected: text(row.expected),
        part: text(row.part), requires_person: Number(row.requires_person) === 1, withdrawn: Number(row.withdrawn) === 1, position: Number(row.position), by_person: Number(row.by_person) === 1, created_at: String(row.created_at) })),
      deliveries: all("deliveries", "round").map((row): DeliveryRow => ({ round: Number(row.round), version: String(row.version), summary: text(row.summary), touches: row.touches_json === null ? null : JSON.parse(String(row.touches_json)) as string[],
        made_in_session: text(row.made_in_session), made_in_run: text(row.made_in_run), delivered_at: String(row.delivered_at) })),
      checks: all("checks", "clock, check_id").map((row): CheckRow => ({ check_id: String(row.check_id), clock: Number(row.clock), requirement_id: String(row.requirement_id), requirement_version: Number(row.requirement_version), round: Number(row.round),
        kind: row.kind as AcceptanceCheck["kind"], verdict: row.verdict as AcceptanceCheck["verdict"], gap: text(row.gap) as AcceptanceCheck["gap"],
        checked_version: String(row.checked_version), method: String(row.method), observed: String(row.observed), evidence: JSON.parse(String(row.evidence_json)) as AcceptanceEvidenceRef[], reported_by: String(row.actor_id), reported_at: String(row.reported_at) })),
      decisions: all("decisions", "clock, decision_id, requirement_id").map((row): DecisionRow => ({ clock: Number(row.clock), decision_id: String(row.decision_id), origin: row.origin as AcceptanceDecisionOrigin, origin_ref: String(row.origin_ref),
        requirement_id: String(row.requirement_id), requirement_version: Number(row.requirement_version), stands_round: Number(row.stands_round), version: String(row.version), decision: row.decision as DecisionRow["decision"],
        note: text(row.note), actor_id: String(row.actor_id), decided_at: String(row.decided_at) })),
      evidence: all("evidence", "recorded_at, evidence_id, withdrawn").map((row): EvidenceRow => ({ evidence_id: String(row.evidence_id), requirement_id: String(row.requirement_id), requirement_version: Number(row.requirement_version),
        round: Number(row.round), version_uuid: String(row.version_uuid), title: String(row.title), withdrawn: Number(row.withdrawn) === 1, recorded_at: String(row.recorded_at) })),
    };
  }

  addEvidence(subjectNo: number, row: EvidenceRow, actorId: string): void {
    this.db.prepare("INSERT INTO acceptance_evidence (evidence_id, subject_no, requirement_id, requirement_version, round, version_uuid, title, withdrawn, actor_id, recorded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(row.evidence_id, subjectNo, row.requirement_id, row.requirement_version, row.round, row.version_uuid, row.title, row.withdrawn ? 1 : 0, actorId, row.recorded_at);
  }

  /** The next tick of a subject's logical clock: one past every check and decision it has, whichever device wrote them (§10.5). */
  nextClock(subjectNo: number): number {
    const row = this.db.prepare("SELECT max(clock) AS clock FROM (SELECT clock FROM acceptance_checks WHERE subject_no = ? UNION ALL SELECT clock FROM acceptance_decisions WHERE subject_no = ?)")
      .get(subjectNo, subjectNo) as Row | undefined;
    return Number(row?.clock ?? 0) + 1;
  }

  addRequirement(subjectNo: number, row: Omit<RequirementRow, "seq">, actorId: string): void {
    this.db.prepare("INSERT INTO acceptance_requirements (subject_no, requirement_id, version, statement, expected, part, requires_person, withdrawn, position, by_person, actor_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(subjectNo, row.requirement_id, row.version, row.statement, row.expected, row.part, row.requires_person ? 1 : 0, row.withdrawn ? 1 : 0, row.position, row.by_person ? 1 : 0, actorId, row.created_at);
  }
  addDelivery(subjectNo: number, row: DeliveryRow, actorId: string): void {
    this.db.prepare("INSERT INTO acceptance_deliveries (subject_no, round, version, summary, touches_json, made_in_session, made_in_run, actor_id, delivered_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(subjectNo, row.round, row.version, row.summary, row.touches === null ? null : JSON.stringify(row.touches), row.made_in_session, row.made_in_run, actorId, row.delivered_at);
  }
  addCheck(subjectNo: number, row: Omit<CheckRow, "check_id" | "clock"> & { check_id?: string; clock?: number }, reporter: { session: string | null; actor_id: string }): void {
    this.db.prepare("INSERT INTO acceptance_checks (check_id, subject_no, clock, requirement_id, requirement_version, round, kind, verdict, gap, checked_version, method, observed, evidence_json, reporter_session, actor_id, reported_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(row.check_id ?? randomUUID(), subjectNo, row.clock ?? this.nextClock(subjectNo), row.requirement_id, row.requirement_version, row.round, row.kind, row.verdict, row.gap, row.checked_version, row.method, row.observed,
        JSON.stringify(row.evidence), reporter.session, reporter.actor_id, row.reported_at);
  }
  addDecision(subjectNo: number, row: Omit<DecisionRow, "clock" | "origin" | "origin_ref"> & Partial<Pick<DecisionRow, "clock" | "origin" | "origin_ref">>): void {
    this.db.prepare("INSERT INTO acceptance_decisions (decision_id, subject_no, clock, requirement_id, requirement_version, stands_round, version, decision, note, origin, origin_ref, actor_id, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(row.decision_id, subjectNo, row.clock ?? this.nextClock(subjectNo), row.requirement_id, row.requirement_version, row.stands_round, row.version, row.decision, row.note,
        row.origin ?? "trusted_decision", row.origin_ref ?? row.decision_id, row.actor_id, row.decided_at);
  }
}
