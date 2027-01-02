import type { SQLInputValue } from "node:sqlite";
import { ActionError, type ActionCallContext, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import { isDirectPerson, type DirectPersonCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { ReplicaDatabase } from "@molis-ai/molis-work-contracts/platform/plugin-registration";
import { PRESENTATION_FORM_KINDS, SURFACE_SLOT_KINDS, type FormKind } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { SurfaceCorrectionInput, SurfaceCorrectionResult, SurfaceSlot } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { identifier, nonEmpty, ownerScope, projectJournal, runWriteTransaction, syncInvalid, type SurfaceCorrectionsDatabase, type WriteControl } from "./person-store.js";
import { invalidInput, isValidTimestamp } from "./ports.js";

export const SURFACE_CORRECTIONS_SCHEMA_SQL = `
  CREATE TABLE surface_corrections (
    actor_id TEXT NOT NULL,
    slot_key TEXT NOT NULL,
    subject_kind TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    correction TEXT NOT NULL,
    form TEXT,
    position INTEGER,
    revision INTEGER NOT NULL,
    recorded_at TEXT NOT NULL,
    PRIMARY KEY (actor_id, slot_key, subject_kind, subject_id, correction)
  );
`;

interface CorrectionRow {
  subject_kind: string;
  subject_id: string;
  correction: SurfaceCorrectionInput["correction"];
  form: FormKind | null;
  position: number | null;
  revision: number;
}

export interface SurfaceCorrection {
  subject?: ActionSubject;
  correction: Exclude<SurfaceCorrectionInput["correction"], "reset">;
  form: FormKind | null;
  position: number | null;
}

export interface SurfaceCorrectionsSnapshot {
  revision: string;
  corrections: SurfaceCorrection[];
}

const slotKey = (slot: SurfaceSlot) => JSON.stringify([slot.kind, slot.plugin_id, slot.slot_id]);
const rowSubject = (row: CorrectionRow) => JSON.stringify([row.subject_kind, row.subject_id]);

function effectiveCorrections(rows: readonly CorrectionRow[]): SurfaceCorrection[] {
  const resets = rows.filter(row => row.correction === "reset");
  const slotReset = resets.find(row => !row.subject_kind)?.revision ?? 0;
  const objects = new Map(resets.filter(row => row.subject_kind).map(row => [rowSubject(row), row.revision]));
  return rows.flatMap(row => {
    if (row.correction === "reset" || row.revision <= Math.max(slotReset, objects.get(rowSubject(row)) ?? 0)) return [];
    const subject = row.subject_kind ? { kind: row.subject_kind, id: row.subject_id } : undefined;
    return [{ ...(subject ? { subject } : {}), correction: row.correction, form: row.form, position: row.position }];
  });
}

type SurfaceCorrectionCaller = Pick<ActionCallContext, "actor_id"> & DirectPersonCaller & Partial<Pick<ActionCallContext, "project_id">>;

/** The host binds the caller and project from the same action context. The store never opens a connection. */
export function createSurfaceCorrections(database: SurfaceCorrectionsDatabase, caller: SurfaceCorrectionCaller) {
  const actorId = caller.actor_id;
  const directHuman = isDirectPerson(caller);
  return {
    read(slot: SurfaceSlot): SurfaceCorrectionsSnapshot {
      if (!directHuman) return { revision: "0", corrections: [] };
      const rows = database.prepare<[string, string], CorrectionRow>(`
        SELECT subject_kind, subject_id, correction, form, position, revision
        FROM surface_corrections WHERE actor_id = ? AND slot_key = ? ORDER BY revision DESC
      `).all(actorId, slotKey(slot));
      return {
        revision: String(rows[0]?.revision ?? 0),
        corrections: effectiveCorrections(rows),
      };
    },
    async correct(input: SurfaceCorrectionInput, control: WriteControl, now: () => string): Promise<SurfaceCorrectionResult> {
      if (!directHuman) throw new ActionError("actions.forbidden", "Only the person may change their surface corrections", { text_key: "common.error.forbidden" });
      const key = slotKey(input.slot);
      const { correction, form, position } = input;
      const kind = input.subject?.kind ?? "", id = input.subject?.id ?? "";
      return runWriteTransaction(database, control, assertCurrent => {
        const found = database.prepare<[string, string], { revision: number | null }>(`
          SELECT MAX(revision) AS revision FROM surface_corrections WHERE actor_id = ? AND slot_key = ?
        `).get(actorId, key)?.revision ?? 0;
        const revision = found + 1;
        if (!Number.isSafeInteger(revision)) throw invalidInput("Surface correction revision is out of range");
        const recordedAt = now();
        assertCurrent();
        database.prepare(`
          INSERT INTO surface_corrections (actor_id, slot_key, subject_kind, subject_id, correction, form, position, revision, recorded_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT (actor_id, slot_key, subject_kind, subject_id, correction) DO UPDATE SET
            form = excluded.form, position = excluded.position, revision = excluded.revision, recorded_at = excluded.recorded_at
        `).run(actorId, key, kind, id, correction, form ?? null, position ?? null, revision, recordedAt);
        return { corrections_revision: String(revision) };
      });
    },
  };
}

export type SurfaceCorrections = ReturnType<typeof createSurfaceCorrections>;

export const SURFACE_CONFIG_JOURNAL = "surface_corrections";
export const surfaceConfigJournal = (project: { id: string; exists: string }) => projectJournal(SURFACE_CONFIG_JOURNAL, project);

const correctionFields = ["slot_key", "subject_kind", "subject_id", "correction", "form", "position", "revision", "recorded_at"] as const;
const correctionColumns = correctionFields.join(",");

function syncedCorrection(input: unknown) {
  if (!isRecord(input) || Object.keys(input).length !== correctionFields.length || correctionFields.some(field => !Object.hasOwn(input, field))) throw syncInvalid();
  const slot: unknown = typeof input.slot_key === "string" ? JSON.parse(input.slot_key) : null;
  if (!Array.isArray(slot) || slot.length !== 3 || !(SURFACE_SLOT_KINDS as readonly unknown[]).includes(slot[0])
    || (slot[0] === "plugin-slot" ? !identifier(slot[1]) || !identifier(slot[2]) : slot[1] !== null || slot[2] !== null)
    || JSON.stringify(slot) !== input.slot_key || !Number.isSafeInteger(input.revision) || Number(input.revision) < 1
    || !isValidTimestamp(input.recorded_at)) throw syncInvalid();
  const hasSubject = nonEmpty(input.subject_kind) && nonEmpty(input.subject_id);
  if (!hasSubject && (input.subject_kind !== "" || input.subject_id !== "")) throw syncInvalid();
  if (input.correction === "form" && (PRESENTATION_FORM_KINDS as readonly unknown[]).includes(input.form) && input.position === null) return input;
  if (input.correction === "pin" && hasSubject && input.form === null && Number.isInteger(input.position)
    && Number(input.position) >= 0) return input;
  if ((input.correction === "reset" || input.correction === "remove" && hasSubject) && input.form === null && input.position === null) return input;
  throw syncInvalid();
}

function readCorrectionList(data: unknown) {
  if (!Array.isArray(data) || data.length > 2000) throw syncInvalid();
  return data.map(syncedCorrection);
}

export function surfaceConfigOwner(db: ReplicaDatabase, projectId: string, actor: string) {
  return {
    ...ownerScope(projectId, SURFACE_CONFIG_JOURNAL, 256 * 1024),
    read() {
      const rows = db.prepare(`SELECT ${correctionColumns} FROM surface_corrections WHERE actor_id=? ORDER BY slot_key,revision`).all(actor);
      return rows.length ? rows.map(syncedCorrection) : null;
    },
    readReceived: (_key: string, data: unknown) => readCorrectionList(data),
    apply(_key: string, data: unknown) {
      const rows = data === null ? [] : readCorrectionList(data);
      const revisions = new Set<string>();
      const identities = new Set<string>();
      for (const row of rows) {
        const revision = JSON.stringify([row.slot_key, row.revision]);
        const id = JSON.stringify([row.slot_key, row.subject_kind, row.subject_id, row.correction]);
        if (revisions.has(revision) || identities.has(id)) throw syncInvalid();
        revisions.add(revision);
        identities.add(id);
      }
      const current = new Map(db.prepare("SELECT slot_key, MAX(revision) AS revision FROM surface_corrections WHERE actor_id=? GROUP BY slot_key")
        .all(actor).map(row => [row.slot_key, Number(row.revision)]));
      const accepted = rows.map(row => {
        const revision = Number(row.revision) + (current.get(row.slot_key as string) ?? 0);
        if (!Number.isSafeInteger(revision)) throw syncInvalid();
        return correctionFields.map(field => field === "revision" ? revision : row[field] as SQLInputValue);
      });
      db.prepare("DELETE FROM surface_corrections WHERE actor_id=?").run(actor);
      const insert = db.prepare(`INSERT INTO surface_corrections (actor_id,${correctionColumns}) VALUES (?,?,?,?,?,?,?,?,?)`);
      for (const row of accepted) insert.run(actor, ...row);
    },
  };
}
