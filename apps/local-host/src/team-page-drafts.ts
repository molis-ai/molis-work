import { ActionError, LOCAL_PERSON_ACTOR_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import { homeTransaction, readStorageSpace, withHomeDatabase, type HomeTables, type PartitionLibrary } from '@molis-ai/molis-work-storage';
import { recoverRoomDrafts, roomDraft } from './team-room-drafts.js';
import { insertedText } from './team-draft-text.js';
import type { TeamDraft } from './team-recovery-drafts.js';

export const TEAM_PAGE_DRAFT_TABLES: HomeTables = {
  block: 'home',
  owner: 'apps/local-host',
  schema: `CREATE TABLE IF NOT EXISTS team_page_drafts (
  actor TEXT NOT NULL, plugin TEXT NOT NULL, install TEXT NOT NULL, project TEXT NOT NULL,
  key TEXT NOT NULL, value TEXT NOT NULL, typed_base TEXT, typed_view_base TEXT, typed_fields TEXT, revision INTEGER NOT NULL,
  PRIMARY KEY(actor, plugin, install, project, key)
);
CREATE TABLE IF NOT EXISTS team_room_drafts (
  actor TEXT NOT NULL, plugin TEXT NOT NULL, install TEXT NOT NULL, project TEXT NOT NULL,
  room TEXT NOT NULL, id TEXT NOT NULL, op TEXT NOT NULL, spans TEXT NOT NULL,
  PRIMARY KEY(actor, plugin, install, project, room, id)
);`,
  forgetProject: {
    id: 'team-page-drafts', label: null,
    forget(db, projectId) {
      db.prepare('DELETE FROM team_room_drafts WHERE project=?').run(projectId);
      db.prepare('DELETE FROM team_page_drafts WHERE project=?').run(projectId);
    },
  },
};
const limit = 16 * 1024 * 1024;
// The CAS API takes two full UTF-8 strings and optionally the original text for a typed raw field.
// JSON escaping can expand a byte to six bytes. Enforce the decoded 16 MiB bound below.
export const TEAM_PAGE_DRAFT_BODY_BYTES = 3 * limit * 6 + 4096;
type Owner = {realtime?: boolean; actor_id: string; plugin_id: string; install_id: string; project_id: string | null};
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
const invalid = () => new ActionError('actions.input_invalid', 'Invalid team page draft', { text_key: 'common.error.invalid' });
const permitted = (value: unknown): value is string | null => value === null || typeof value === 'string' && Buffer.byteLength(value) <= limit;

export function teamPageDraft(home: string, owner: Owner, body: Record<string, unknown>) {
  if (owner.actor_id !== LOCAL_PERSON_ACTOR_ID || readStorageSpace(home)?.kind !== 'team')
    throw new ActionError('actions.forbidden', 'Current team page required', { text_key: 'common.error.forbidden' });
  if (typeof body.key !== 'string' || !body.key || body.key.length > 256
      || ('value' in body && !permitted(body.value))) throw invalid();
  if (body.room === true) {
    if (!owner.realtime || !owner.project_id || Object.keys(body).some(key => !['key','value','room'].includes(key))) throw invalid();
    const scope = [owner.actor_id, owner.plugin_id, owner.install_id, owner.project_id, body.key];
    return withHomeDatabase(home, TEAM_PAGE_DRAFT_TABLES, ({writer}) =>
      homeTransaction(writer, () => roomDraft(writer, scope, body.value), TEAM_PAGE_DRAFT_TABLES.owner));
  }
  if (Object.keys(body).some(key => !['key','value','expected','typedBase','typedFields'].includes(key))
      || ('expected' in body && (!('value' in body) || !permitted(body.expected)))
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
  const { key } = body;
  const identity = [owner.actor_id, owner.plugin_id, owner.install_id, owner.project_id ?? '', key];
  return withHomeDatabase(home, TEAM_PAGE_DRAFT_TABLES, ({reader, writer}) => {
    const locate = ' FROM team_page_drafts WHERE actor=? AND plugin=? AND install=? AND project=? AND key=?';
    if (!('value' in body)) return {value: reader.prepare('SELECT value' + locate).get(...identity)?.value ?? null};
    const { value } = body;
    if (!permitted(value)) throw invalid();
    return homeTransaction(writer, () => {
      const row = writer.prepare('SELECT value,typed_base,typed_view_base,typed_fields' + locate).get(...identity);
      if ('expected' in body && (row?.value ?? null) !== body.expected) return {swapped: false};
      if (value === null) writer.prepare('DELETE' + locate).run(...identity);
      else {
        // A remounted raw textarea starts with the pending draft and keeps its original shared baseline.
        const viewBase = typeof body.typedBase === 'string' ? body.typedBase : null;
        const typedBase = row && typeof row.typed_base === 'string' && (row.value === value || row.value === viewBase || row.typed_view_base === viewBase)
          ? row.typed_base : viewBase;
        writer.prepare(`INSERT INTO team_page_drafts VALUES (?,?,?,?,?,?,?,?,?,1) ON CONFLICT(actor,plugin,install,project,key)
          DO UPDATE SET value=excluded.value,typed_base=excluded.typed_base,typed_view_base=excluded.typed_view_base,typed_fields=excluded.typed_fields,revision=team_page_drafts.revision+1`)
          .run(...identity,value,typedBase,viewBase,fieldEvidence(key,value,row,edits));
      }
      return {swapped: true};
    }, TEAM_PAGE_DRAFT_TABLES.owner);
  });
}

export function recoverPageDrafts(db: PartitionLibrary['reader']): TeamDraft[] {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='team_page_drafts'").get()) return [];
  const result = recoverRoomDrafts(db);
  for (const row of db.prepare('SELECT * FROM team_page_drafts WHERE actor=? ORDER BY plugin,install,project,key').iterate(LOCAL_PERSON_ACTOR_ID)) {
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
