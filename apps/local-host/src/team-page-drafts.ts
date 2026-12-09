import { ActionError, LOCAL_PERSON_ACTOR_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import { openBaselineHomeSqlite, readStorageSpace, type HomeStoreDeclaration, type openHomeSqliteFile, type SqliteBaseline } from '@molis-ai/molis-work-storage';
import { insertedText } from './team-draft-text.js';
import type { TeamDraft } from './team-recovery-drafts.js';

export const TEAM_PAGE_DRAFT_STORE = 'team-page-drafts';
const baseline: SqliteBaseline = {version: 1, upgrades: [], schema: `
CREATE TABLE page_drafts (
  actor TEXT NOT NULL, plugin TEXT NOT NULL, install TEXT NOT NULL, project TEXT NOT NULL,
  key TEXT NOT NULL, value TEXT NOT NULL, typed_base TEXT, typed_view_base TEXT, typed_fields TEXT, revision INTEGER NOT NULL,
  PRIMARY KEY(actor, plugin, install, project, key)
);`};
export const TEAM_PAGE_DRAFT_HOME_STORE: HomeStoreDeclaration = {path: TEAM_PAGE_DRAFT_STORE, library: {baseline}};
const limit = 16 * 1024 * 1024;
// The CAS API takes two full UTF-8 strings and optionally the original text for a typed raw field.
// JSON escaping can expand a byte to six bytes. Enforce the decoded 16 MiB bound below.
export const TEAM_PAGE_DRAFT_BODY_BYTES = 3 * limit * 6 + 4096;
type Owner = {actor_id: string; plugin_id: string; install_id: string; project_id: string | null};
type TypedField = {name: string; base: string};
function formFields(key: string, raw: unknown): Record<string, string> {
  if (!key.startsWith('form-draft:') || typeof raw !== 'string') return {};
  try {
    const value = JSON.parse(raw);
    return value?.fields && typeof value.fields === 'object' && !Array.isArray(value.fields) ? value.fields : {};
  } catch { return {}; }
}

// Keep only fields actually seen in a local input event. When a different field
// changes or a restored form is re-saved, retain prior evidence for unchanged text.
function fieldEvidence(key: string, next: string, row: {value?: unknown; typed_fields?: unknown} | undefined, edits: TypedField[]) {
  const current = formFields(key,next), previous = formFields(key,row?.value);
  const kept: Record<string,{origin:string;view:string}> = Object.create(null);
  const prior: Record<string,{origin:string;view:string}> = typeof row?.typed_fields === 'string' ? JSON.parse(row.typed_fields) : {};
  for (const [name,base] of Object.entries(prior)) {
    if (typeof current[name] === 'string' && current[name] === previous[name]) kept[name]=base;
  }
  for (const typed of edits) {
    if (typeof current[typed.name] !== 'string') throw invalid();
    const last = Object.hasOwn(prior,typed.name) ? prior[typed.name] : undefined;
    const continued = last && (previous[typed.name] === typed.base || last.view === typed.base || previous[typed.name] === current[typed.name]);
    kept[typed.name] = {origin: continued ? last.origin : typed.base, view: typed.base};
  }
  return Object.keys(kept).length ? JSON.stringify(kept) : null;
}
const invalid = () => new ActionError('actions.input_invalid', '草稿无效');
const permitted = (value: unknown): value is string | null => value === null || typeof value === 'string' && Buffer.byteLength(value) <= limit;

export function teamPageDraft(home: string, owner: Owner, body: Record<string, unknown>) {
  if (owner.actor_id !== LOCAL_PERSON_ACTOR_ID || readStorageSpace(home)?.kind !== 'team')
    throw new ActionError('actions.forbidden', '需要当前团队页面');
  if (typeof body.key !== 'string' || !body.key || body.key.length > 256
      || Object.keys(body).some(key => !['key','value','expected','typedBase','typedFields'].includes(key))
      || ('value' in body && !permitted(body.value)) || ('expected' in body && (!('value' in body) || !permitted(body.expected)))
      || ('typedBase' in body && (typeof body.value !== 'string' || typeof body.typedBase !== 'string' || !permitted(body.typedBase)))) throw invalid();
  const edits: TypedField[] = [];
  if (body.typedFields !== undefined) {
    if (!Array.isArray(body.typedFields) || typeof body.value !== 'string' || body.typedBase !== undefined) throw invalid();
    let size = 0;
    const names = new Set<string>();
    for (const field of body.typedFields) {
      if (!field || typeof field !== 'object' || typeof field.name !== 'string' || !field.name || names.has(field.name) ||
        typeof field.base !== 'string') throw invalid();
      size += Buffer.byteLength(field.base) + Buffer.byteLength(field.name);
      if (size > limit) throw invalid();
      names.add(field.name);
      edits.push({name: field.name, base: field.base});
    }
  }
  const identity = [owner.actor_id, owner.plugin_id, owner.install_id, owner.project_id ?? '', body.key];
  const db = openBaselineHomeSqlite(home, TEAM_PAGE_DRAFT_STORE, baseline);
  try {
    const write = 'value' in body;
    if (write) db.exec('BEGIN IMMEDIATE');
    const row = db.prepare('SELECT value,typed_base,typed_view_base,typed_fields FROM page_drafts WHERE actor=? AND plugin=? AND install=? AND project=? AND key=?').get(...identity);
    if (!write) return {value: row?.value ?? null};
    if ('expected' in body && (row?.value ?? null) !== body.expected) {
      db.exec('ROLLBACK'); return {swapped: false};
    }
    if (body.value === null) db.prepare('DELETE FROM page_drafts WHERE actor=? AND plugin=? AND install=? AND project=? AND key=?').run(...identity);
    else {
      // A remounted raw textarea can start with this same pending draft. Preserve its original
      // shared baseline so a later keystroke cannot lose the previous session's unsent edits.
      const typedBase = row && typeof row.typed_base === 'string' && (row.value === body.value || row.value === body.typedBase || row.typed_view_base === body.typedBase)
        ? row.typed_base : typeof body.typedBase === 'string' ? body.typedBase : null;
      db.prepare(`INSERT INTO page_drafts VALUES (?,?,?,?,?,?,?,?,?,1) ON CONFLICT(actor,plugin,install,project,key)
        DO UPDATE SET value=excluded.value,typed_base=excluded.typed_base,typed_view_base=excluded.typed_view_base,typed_fields=excluded.typed_fields,revision=page_drafts.revision+1`).run(...identity,body.value as string,typedBase,typeof body.typedBase === "string" ? body.typedBase : null,fieldEvidence(body.key,body.value as string,row,edits));
    }
    db.exec('COMMIT'); return {swapped: true};
  } finally { db.close(); }
}

export function recoverPageDrafts(db: ReturnType<typeof openHomeSqliteFile>): TeamDraft[] {
  const result: TeamDraft[] = [];
  for (const row of db.prepare('SELECT * FROM page_drafts WHERE actor=? ORDER BY plugin,install,project,key').iterate(LOCAL_PERSON_ACTOR_ID)) {
    const add = (field: string|null, next: string, base: string) => {
      const text = insertedText(next, base);
      if (text) result.push({owner: String(row.plugin), projectId: row.project ? String(row.project) : null,
        key: JSON.stringify([row.install,row.key,field]), revision: Number(row.revision), text});
    };
    if (typeof row.value !== 'string') throw new Error('TEAM_DRAFT_UNREADABLE');
    if (typeof row.typed_base === 'string') { add(null,row.value,row.typed_base); continue; }
    if (typeof row.typed_fields !== 'string') continue;
    const fields = formFields(String(row.key),row.value);
    for (const [field, base] of Object.entries(JSON.parse(row.typed_fields))) {
      if (!base || typeof base !== 'object' || !('origin' in base) || typeof base.origin !== 'string' || typeof fields[field] !== 'string') throw new Error('TEAM_DRAFT_UNREADABLE');
      add(field,fields[field]!,base.origin);
    }
  }
  return result;
}
