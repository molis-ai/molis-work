import { withHomeDatabase } from "@molis-ai/molis-work-storage";
import type { Verification, VerificationRoute } from "./verification.js";
import { PLUGIN_STUDIO_HOME_TABLES } from "./drafts.js";
import type { MovedProblem } from "./moved.js";
import type { StudioRemoved } from "./removed.js";

// What a draft is to do and what QA found (114-1). They stand beside the draft and are deleted with it: the platform's own acceptance record
// is append-only and synced, so it could not go with a draft the person deletes. Whether the work is done is read from these rows alone,
// never from what anybody wrote in a reply (decision 90). It decides when the team may stop, never whether the person may install.

export interface StudioRequirement {
  readonly requirement_id: string;
  readonly statement: string;
  /** What is seen when it holds. */
  readonly expected: string;
  readonly via: VerificationRoute;
  readonly capability_id?: string;
}

export const STUDIO_QA_RESULTS = ["passed", "failed", "unverifiable"] as const;
export type StudioQaResult = (typeof STUDIO_QA_RESULTS)[number];

/** What the person found when they tried it themselves. It is their own word, never QA's. */
export const STUDIO_PERSON_RESULTS = ["right", "wrong"] as const;
export interface StudioPersonFinding { readonly requirement_id: string; readonly result: (typeof STUDIO_PERSON_RESULTS)[number]; readonly note?: string }

/** How many checks in which a requirement fails it takes until it is the person's to settle: the team stops at it, whatever else it goes on with. */
export const STUDIO_TRIES = 3;

export interface StudioQaFinding {
  readonly requirement_id: string;
  readonly result: StudioQaResult;
  readonly evidence: string;
  /** The earlier build with an independently verified pass for unchanged backend code. */
  readonly carried_from?: string;
}

/** One requirement as it stands on a build: what QA last recorded for that build, or nothing yet. */
export interface StudioRequirementState extends StudioRequirement {
  readonly result: StudioQaResult | null;
  readonly evidence?: string;
  readonly verification?: Verification;
  readonly carried_from?: string;
  /** In how many checks since the person's last word it failed, once that is `STUDIO_TRIES`. With no result on this build, `evidence` and `verification` are those of the last of them. */
  readonly stuck?: number;
  /** What the person last said of it, and on which build. */
  readonly person?: Omit<StudioPersonFinding, "requirement_id"> & { readonly version: string };
}

/** What QA's last word was, requirement by requirement, on one build it checked. */
export interface StudioQaCheck { readonly version: string; readonly passed: number; readonly failed: number; readonly unverifiable: number }

/** The whole list on the latest build. `version` is null while the draft has no build that worked. */
export interface StudioQaState {
  readonly version: string | null;
  /** Shown to the person with the last usable build after a failed attempt. */
  readonly previous?: true;
  /** The look the person asked for, in their words; null while its pages are made of the workbench's component board, as they are unless asked. */
  readonly look: string | null;
  /** What the pages draw themselves though nobody asked for that. The work is not done while there is any. */
  readonly drawn: readonly string[];
  /** What this version gets wrong with the tables the installed one keeps the person's data in, where there is any (`moved.ts`). The work is not done while there is. */
  readonly moved?: readonly { readonly code: MovedProblem["code"]; readonly text: string }[];
  /** What this version has no more of the installed one, and what the person was asked about that (`removed.ts`). The work is not done while they have not agreed. */
  readonly removed?: readonly StudioRemoved[];
  readonly requirements: readonly StudioRequirementState[];
}

type Row = { requirement_id: string; statement: string; expected: string; via: VerificationRoute; capability_id: string | null };
type RecordRow = { requirement_id: string; result: StudioQaResult | "checking"; evidence: string; carried_from: string | null; verification: string | null };

/** The requirement list and QA records of the person's drafts, in the Studio's own `home.db` tables. A draft that is gone takes no more of either. */
export class StudioQa {
  constructor(private readonly home: string, private readonly now: () => Date = () => new Date()) {}

  private db<T>(fn: Parameters<typeof withHomeDatabase<T>>[2]): T {
    return withHomeDatabase(this.home, PLUGIN_STUDIO_HOME_TABLES, fn);
  }

  requirements(buildUuid: string): StudioRequirement[] {
    return this.db(({ reader }) => reader.prepare("SELECT requirement_id, statement, expected, via, capability_id FROM plugin_studio_requirements WHERE build_uuid = ? ORDER BY position").all(buildUuid) as Row[])
      .map(({ requirement_id, statement, expected, via, capability_id }) => ({ requirement_id, statement, expected, via, ...(capability_id ? { capability_id } : {}) }));
  }

  /**
   * Replaces the whole list. An entry left as it was keeps its id, and with it what QA found; one that was reworded is another requirement
   * with an id nothing had before, so no earlier pass counts for it. `look` is what the person asked of its looks; left out, that stays as it was.
   */
  save(buildUuid: string, given: readonly Omit<StudioRequirement, "requirement_id">[], assertCurrent: () => void = () => {}, look?: string | null): StudioRequirement[] {
    this.db(({ writer }) => {
      assertCurrent();
      if (!writer.prepare("SELECT 1 FROM plugin_studio_drafts WHERE build_uuid = ?").get(buildUuid)) return;
      if (look === null) writer.prepare("DELETE FROM plugin_studio_looks WHERE build_uuid = ?").run(buildUuid);
      else if (look !== undefined) writer.prepare("INSERT INTO plugin_studio_looks (build_uuid, asked) VALUES (?, ?) ON CONFLICT(build_uuid) DO UPDATE SET asked = excluded.asked").run(buildUuid, look);
      const before = writer.prepare("SELECT requirement_id, statement, expected, via, capability_id FROM plugin_studio_requirements WHERE build_uuid = ? ORDER BY position").all(buildUuid) as Row[];
      const used = writer.prepare(`SELECT requirement_id FROM plugin_studio_requirements WHERE build_uuid = ?1
        UNION SELECT requirement_id FROM plugin_studio_qa_records WHERE build_uuid = ?1`).all(buildUuid) as { requirement_id: string }[];
      let last = Math.max(0, ...used.map(({ requirement_id }) => Number(requirement_id.slice(1))));
      const kept = [...before];
      writer.prepare("DELETE FROM plugin_studio_requirements WHERE build_uuid = ?").run(buildUuid);
      given.forEach(({ statement, expected, via, capability_id }, position) => {
        const at = kept.findIndex(row => row.statement === statement && row.expected === expected && row.via === via && row.capability_id === (capability_id ?? null));
        const id = at < 0 ? `r${++last}` : kept.splice(at, 1)[0]!.requirement_id;
        writer.prepare("INSERT INTO plugin_studio_requirements (build_uuid, requirement_id, position, statement, expected, via, capability_id) VALUES (?, ?, ?, ?, ?, ?, ?)").run(buildUuid, id, position, statement, expected, via, capability_id ?? null);
      });
    });
    return this.requirements(buildUuid);
  }

  /** Whether QA itself saw this requirement pass on that build. A pass that was carried over is no ground to carry on from. */
  passedOn(buildUuid: string, requirementId: string, version: string): boolean {
    const last = this.db(({ reader }) => reader.prepare(`SELECT result, carried_from, verification FROM plugin_studio_qa_records WHERE build_uuid = ? AND requirement_id = ? AND version = ?
      ORDER BY record_id DESC LIMIT 1`).get(buildUuid, requirementId, version)) as Pick<RecordRow, "result" | "carried_from" | "verification"> | undefined;
    if (last?.result !== "passed" || last.carried_from !== null || !last.verification) return false;
    const { steps } = JSON.parse(last.verification) as Verification;
    return steps.length > 0 && steps.every(step => step.ok && step.kind === "invoke" && !step.plugin_uuid);
  }

  /** Replace an older pass immediately. An interrupted run leaves its completed steps, never a pass. One that settled nothing is withdrawn, and what was found before stands. */
  begin(buildUuid: string, version: string, session: string, requirement: string, instance: string) {
    const id = this.db(({ writer }) => writer.prepare(`INSERT INTO plugin_studio_qa_records
      (build_uuid, requirement_id, version, result, evidence, session_id, created_at, verification)
      VALUES (?, ?, ?, 'checking', '', ?, ?, ?)`).run(buildUuid, requirement, version, session, this.now().toISOString(), JSON.stringify({ instance, steps: [] })).lastInsertRowid);
    return {
      keep: (verification: Verification, final?: { result: "passed" | "failed"; evidence: string }) => this.db(({ writer }) => {
        writer.prepare(`UPDATE plugin_studio_qa_records SET result = ?, evidence = ?, verification = ?
          WHERE record_id = ? AND build_uuid = ? AND requirement_id = ? AND version = ? AND session_id = ? AND result = 'checking'`)
          .run(final?.result ?? "checking", final?.evidence ?? "", JSON.stringify(verification), id, buildUuid, requirement, version, session);
      }),
      withdraw: () => this.db(({ writer }) => { writer.prepare("DELETE FROM plugin_studio_qa_records WHERE record_id = ? AND build_uuid = ? AND result = 'checking'").run(id, buildUuid); }),
    };
  }

  /** The person has said something, or answered: how often a requirement failed is counted anew. */
  anew(buildUuid: string): void {
    this.db(({ writer }) => writer.prepare(`INSERT INTO plugin_studio_tries (build_uuid, after_record)
      SELECT ?1, (SELECT COALESCE(MAX(record_id), 0) FROM plugin_studio_qa_records WHERE build_uuid = ?1) WHERE EXISTS (SELECT 1 FROM plugin_studio_drafts WHERE build_uuid = ?1)
      ON CONFLICT(build_uuid) DO UPDATE SET after_record = excluded.after_record`).run(buildUuid));
  }

  /** Each requirement that QA looked at since then and that failed, with the last such finding. One check is one conversation of QA's on one build; once it passes, what went before counts no more. */
  private unpassed(buildUuid: string): Map<string, { readonly checks: Set<string>; readonly last: RecordRow }> {
    const rows = this.db(({ reader }) => reader.prepare(`SELECT requirement_id, version, session_id, result, evidence, carried_from, verification FROM plugin_studio_qa_records
      WHERE build_uuid = ?1 AND record_id > COALESCE((SELECT after_record FROM plugin_studio_tries WHERE build_uuid = ?1), 0) ORDER BY record_id`).all(buildUuid)) as (RecordRow & { version: string; session_id: string })[];
    const found = new Map<string, { readonly checks: Set<string>; readonly last: RecordRow }>();
    for (const row of rows) {
      if (row.result === "passed") found.delete(row.requirement_id);
      // One that was cut off found nothing, and what cannot be checked here has not failed: that stops the team as it is, and the person looks at it.
      else if (row.result === "failed") found.set(row.requirement_id, { checks: (found.get(row.requirement_id)?.checks ?? new Set<string>()).add(`${row.session_id} ${row.version}`), last: row });
    }
    return found;
  }

  /** Each build QA checked, in the order it did: the first is what the team handed over by itself, each later one is what came of sending it back. */
  checks(buildUuid: string): StudioQaCheck[] {
    const said = this.db(({ reader }) => reader.prepare("SELECT requirement_id, version, result FROM plugin_studio_qa_records WHERE build_uuid = ? ORDER BY record_id").all(buildUuid)) as (Pick<RecordRow, "requirement_id" | "result"> & { version: string })[];
    const builds = new Map<string, Map<string, StudioQaResult>>();
    for (const { version, requirement_id, result } of said) {
      const last = builds.get(version) ?? new Map<string, StudioQaResult>();
      builds.set(version, last);
      // A check that was cut off takes the place of what was found before, and found nothing itself.
      if (result === "checking") last.delete(requirement_id); else last.set(requirement_id, result);
    }
    return [...builds].map(([version, last]) => {
      const count = (wanted: StudioQaResult) => [...last.values()].filter(result => result === wanted).length;
      return { version, passed: count("passed"), failed: count("failed"), unverifiable: count("unverifiable") };
    });
  }

  /** Adds QA's findings on one build. What was recorded before stays: the last word on a build is the one that counts. */
  record(buildUuid: string, version: string, sessionId: string, findings: readonly StudioQaFinding[], assertCurrent: () => void = () => {}): void {
    this.db(({ writer }) => {
      assertCurrent();
      const insert = writer.prepare(`INSERT INTO plugin_studio_qa_records (build_uuid, requirement_id, version, result, evidence, carried_from, session_id, created_at)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE EXISTS (SELECT 1 FROM plugin_studio_requirements WHERE build_uuid = ?1 AND requirement_id = ?2)`);
      for (const { requirement_id, result, evidence, carried_from } of findings) {
        insert.run(buildUuid, requirement_id, version, result, evidence, carried_from ?? null, sessionId, this.now().toISOString());
      }
    });
  }

  /** Records what the person found on one build, beside what QA recorded. */
  said(buildUuid: string, version: string, { requirement_id, result, note }: StudioPersonFinding, assertCurrent: () => void = () => {}): void {
    this.db(({ writer }) => {
      assertCurrent();
      writer.prepare(`INSERT INTO plugin_studio_person_records (build_uuid, requirement_id, version, result, note, created_at)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM plugin_studio_requirements WHERE build_uuid = ?1 AND requirement_id = ?2)
        ON CONFLICT(build_uuid, requirement_id) DO UPDATE SET version = excluded.version, result = excluded.result, note = excluded.note, created_at = excluded.created_at`)
        .run(buildUuid, requirement_id, version, result, note ?? null, this.now().toISOString());
    });
  }

  /** `drawn`: what the latest build's pages draw themselves; it counts only while the person asked for no look. */
  state(buildUuid: string, version: string | null, drawn: readonly string[] = []): StudioQaState {
    const look = (this.db(({ reader }) => reader.prepare("SELECT asked FROM plugin_studio_looks WHERE build_uuid = ?").get(buildUuid)) as { asked: string } | undefined)?.asked ?? null;
    const found = version === null ? [] : this.db(({ reader }) => reader.prepare(`SELECT requirement_id, result, evidence, carried_from, verification FROM plugin_studio_qa_records
      WHERE build_uuid = ? AND version = ? ORDER BY record_id`).all(buildUuid, version)) as RecordRow[];
    const last = new Map(found.map(row => [row.requirement_id, row]));
    const said = new Map((this.db(({ reader }) => reader.prepare("SELECT requirement_id, version, result, note FROM plugin_studio_person_records WHERE build_uuid = ?").all(buildUuid)) as
      { requirement_id: string; version: string; result: StudioPersonFinding["result"]; note: string | null }[]).map(row => [row.requirement_id, row]));
    const unpassed = this.unpassed(buildUuid);
    return { version, look, drawn: look === null ? drawn : [], requirements: this.requirements(buildUuid).map(requirement => {
      const tried = unpassed.get(requirement.requirement_id), stuck = tried && tried.checks.size >= STUDIO_TRIES ? tried.checks.size : undefined;
      const row = last.get(requirement.requirement_id) ?? (stuck === undefined ? undefined : { ...tried!.last, result: "checking" as const }), person = said.get(requirement.requirement_id);
      return { ...requirement, result: row?.result === "checking" ? null : row?.result ?? null, ...(stuck === undefined ? {} : { stuck }), ...(row?.evidence ? { evidence: row.evidence } : {}),
        ...(row?.verification ? { verification: JSON.parse(row.verification) as Verification } : {}), ...(row?.carried_from ? { carried_from: row.carried_from } : {}),
        ...(person ? { person: { result: person.result, version: person.version, ...(person.note === null ? {} : { note: person.note }) } } : {}) };
    }) };
  }
}
