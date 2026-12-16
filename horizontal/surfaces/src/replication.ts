import { ActionError } from '@molis-ai/molis-work-contracts/platform/actions';
import { PRESENTATION_FORM_KINDS, SURFACE_SLOT_KINDS } from '@molis-ai/molis-work-contracts/platform/presentation';
import type { ReplicaDatabase } from '@molis-ai/molis-work-contracts/platform/plugin-registration';
import { isRecord } from '@molis-ai/molis-work-plugin-sdk';
import type { SQLInputValue } from 'node:sqlite';
import type { HomeLayout } from '@molis-ai/molis-work-contracts/services/surface-composition';
import { homeCustomPageAssetOf, type HomeCustomPageAsset } from './custom-pages.js';
import { homeLayoutOf } from './layout.js';

export const SURFACE_CONFIG_JOURNAL = 'surface_corrections';
export function surfaceConfigJournal(project: { id: string; exists: string }) {
  return { table: 'surface_corrections', key: () => `json_array(${project.id},'${SURFACE_CONFIG_JOURNAL}',${project.id})`,
    eligible: () => project.exists };
}

const fields = ['slot_key', 'subject_kind', 'subject_id', 'correction', 'form', 'position', 'revision', 'recorded_at'] as const;
const columns = fields.join(',');
const invalid = () => new ActionError('actions.input_invalid', "Invalid synced surface composition", { text_key: "common.error.invalid" });
const identifier = (value: unknown) => typeof value === 'string' && value.length > 0 && value.length <= 200;

function correction(input: unknown) {
  if (!isRecord(input) || Object.keys(input).length !== fields.length || fields.some(field => !Object.hasOwn(input, field))) throw invalid();
  const row = input;
  const slot: unknown = typeof row.slot_key === 'string' ? JSON.parse(row.slot_key) : null;
  if (!Array.isArray(slot) || slot.length !== 3 || !(SURFACE_SLOT_KINDS as readonly unknown[]).includes(slot[0])
    || (slot[0] === 'plugin-slot' ? !identifier(slot[1]) || !identifier(slot[2]) : slot[1] !== null || slot[2] !== null)
    || JSON.stringify(slot) !== row.slot_key || !Number.isSafeInteger(row.revision) || Number(row.revision) < 1
    || typeof row.recorded_at !== 'string' || !Number.isFinite(Date.parse(row.recorded_at))) throw invalid();
  const hasSubject = typeof row.subject_kind === "string" && row.subject_kind.length > 0 && typeof row.subject_id === "string" && row.subject_id.length > 0;
  if (!hasSubject && (row.subject_kind !== '' || row.subject_id !== '')) throw invalid();
  if (row.correction === 'form' && (PRESENTATION_FORM_KINDS as readonly unknown[]).includes(row.form) && row.position === null) return row;
  if (row.correction === 'pin' && hasSubject && row.form === null && Number.isInteger(row.position)
    && Number(row.position) >= 0) return row;
  if ((row.correction === 'reset' || row.correction === 'remove' && hasSubject) && row.form === null && row.position === null) return row;
  throw invalid();
}

export function surfaceConfigOwner(db: ReplicaDatabase, projectId: string, actor: string) {
  const expected = JSON.stringify([projectId, SURFACE_CONFIG_JOURNAL, projectId]);
  return {
    maximumBytes: 256 * 1024,
    key(key: string) { if (key !== expected) throw invalid(); },
    belongsToProject: (key: string, project: string) => key === expected && project === projectId,
    read() {
      const rows = db.prepare(`SELECT ${columns} FROM surface_corrections WHERE actor_id=? ORDER BY slot_key,revision`).all(actor);
      return rows.length ? rows.map(correction) : null;
    },
    readReceived(_key: string, data: unknown) {
      if (!Array.isArray(data) || data.length > 2000) throw invalid();
      return data.map(correction);
    },
    apply(_key: string, data: unknown) {
      if (data !== null && (!Array.isArray(data) || data.length > 2000)) throw invalid();
      const rows = (data ?? []).map(correction);
      const revisions = new Set<string>();
      const identities = new Set<string>();
      for (const row of rows) {
        const revision = JSON.stringify([row.slot_key, row.revision]);
        const id = JSON.stringify([row.slot_key, row.subject_kind, row.subject_id, row.correction]);
        if (revisions.has(revision) || identities.has(id)) throw invalid();
        revisions.add(revision);
        identities.add(id);
      }
      const current = new Map(db.prepare('SELECT slot_key, MAX(revision) AS revision FROM surface_corrections WHERE actor_id=? GROUP BY slot_key')
        .all(actor).map(row => [row.slot_key, Number(row.revision)]));
      db.prepare('DELETE FROM surface_corrections WHERE actor_id=?').run(actor);
      const insert = db.prepare(`INSERT INTO surface_corrections (actor_id,${columns}) VALUES (?,?,?,?,?,?,?,?,?)`);
      for (const row of rows) {
        const revision = Number(row.revision) + (current.get(row.slot_key as string) ?? 0);
        if (!Number.isSafeInteger(revision)) throw invalid();
        insert.run(actor, ...fields.map(field => field === 'revision' ? revision : row[field] as SQLInputValue));
      }
    },
  };
}

/**
 * The person's home layout goes only between the person's own devices (batch 113 home cut 1): one key per project, and a device reads and
 * writes only its own person's row. What arrives replaces that row whole; two devices that both changed it meet at the replica's conflict
 * exit (C-12).
 */
export const HOME_LAYOUT_JOURNAL = 'home_layouts';
export function homeLayoutJournal(project: { id: string; exists: string }) {
  return { table: 'home_layouts', key: () => `json_array(${project.id},'${HOME_LAYOUT_JOURNAL}',${project.id})`, eligible: () => project.exists };
}

/** What goes between devices: the arrangement in effect, and the one undo brings back when there is one (`previous` absent: none). */
interface HomeLayoutWire { layout: HomeLayout | null; previous?: { layout: HomeLayout | null }; updated_at: string }

function homeLayoutRow(input: unknown): HomeLayoutWire {
  if (!isRecord(input) || typeof input.updated_at !== 'string' || !Number.isFinite(Date.parse(input.updated_at))) throw invalid();
  const layoutOf = (value: unknown) => value === null ? null : homeLayoutOf(value);
  if (input.previous !== undefined && !isRecord(input.previous)) throw invalid();
  return { layout: layoutOf(input.layout), ...(input.previous ? { previous: { layout: layoutOf(input.previous.layout) } } : {}), updated_at: input.updated_at };
}

export function homeLayoutOwner(db: ReplicaDatabase, projectId: string, actor: string) {
  const expected = JSON.stringify([projectId, HOME_LAYOUT_JOURNAL, projectId]);
  return {
    maximumBytes: 1024 * 1024,
    key(key: string) { if (key !== expected) throw invalid(); },
    belongsToProject: (key: string, project: string) => key === expected && project === projectId,
    read(): HomeLayoutWire | null {
      const row = db.prepare('SELECT layout_json, previous_json, updated_at FROM home_layouts WHERE actor_id=?').get(actor) as
        { layout_json: string; previous_json: string | null; updated_at: string } | undefined;
      return row ? homeLayoutRow({ layout: JSON.parse(row.layout_json), ...(row.previous_json === null ? {} : { previous: { layout: JSON.parse(row.previous_json) } }),
        updated_at: row.updated_at }) : null;
    },
    readReceived(_key: string, data: unknown) { return homeLayoutRow(data); },
    apply(_key: string, data: unknown) {
      if (data === null) { db.prepare('DELETE FROM home_layouts WHERE actor_id=?').run(actor); return; }
      const row = homeLayoutRow(data);
      db.prepare(`INSERT INTO home_layouts (actor_id, layout_json, previous_json, updated_at) VALUES (?,?,?,?)
        ON CONFLICT (actor_id) DO UPDATE SET layout_json=excluded.layout_json, previous_json=excluded.previous_json, updated_at=excluded.updated_at`)
        .run(actor, JSON.stringify(row.layout), row.previous ? JSON.stringify(row.previous.layout) : null, row.updated_at);
    },
  };
}

/**
 * Custom page block assets belong only to the person who owns them (batch 113 home cut 2, C-11): replicated per actor between
 * the person's own devices through the same personal-config conflict exit (C-12).
 */
export const HOME_CUSTOM_PAGES_JOURNAL = 'home_custom_pages';
export function homeCustomPageJournal(project: { id: string; exists: string }) {
  return { table: 'home_custom_pages', key: () => `json_array(${project.id},'${HOME_CUSTOM_PAGES_JOURNAL}',${project.id})`, eligible: () => project.exists };
}

function homeCustomPageList(input: unknown): HomeCustomPageAsset[] {
  if (!Array.isArray(input)) throw invalid();
  const rows = input.map(homeCustomPageAssetOf);
  const ids = new Set(rows.map(row => row.asset_id));
  if (ids.size !== rows.length) throw invalid();
  return rows;
}

export function homeCustomPageOwner(db: ReplicaDatabase, projectId: string, actor: string) {
  const expected = JSON.stringify([projectId, HOME_CUSTOM_PAGES_JOURNAL, projectId]);
  return {
    maximumBytes: 4 * 1024 * 1024,
    key(key: string) { if (key !== expected) throw invalid(); },
    belongsToProject: (key: string, project: string) => key === expected && project === projectId,
    read(): HomeCustomPageAsset[] | null {
      const rows = db.prepare('SELECT asset_id, title, html, css, js, updated_at FROM home_custom_pages WHERE actor_id=? ORDER BY asset_id').all(actor);
      return rows.length ? homeCustomPageList(rows) : null;
    },
    readReceived(_key: string, data: unknown) { return homeCustomPageList(data); },
    apply(_key: string, data: unknown) {
      db.prepare('DELETE FROM home_custom_pages WHERE actor_id=?').run(actor);
      if (data === null) return;
      const rows = homeCustomPageList(data);
      const insert = db.prepare('INSERT INTO home_custom_pages (actor_id, asset_id, title, html, css, js, updated_at) VALUES (?,?,?,?,?,?,?)');
      for (const row of rows) insert.run(actor, row.asset_id, row.title, row.html, row.css, row.js, row.updated_at);
    },
  };
}
