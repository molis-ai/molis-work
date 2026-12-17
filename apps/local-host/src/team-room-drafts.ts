import { ActionError, LOCAL_PERSON_ACTOR_ID } from '@molis-ai/molis-work-contracts/platform/actions';
import { isRecord } from '@molis-ai/molis-work-contracts/platform/json';
import type { RealtimeDraftSpan } from '@molis-ai/molis-work-contracts/platform/realtime';
import type { PartitionLibrary } from '@molis-ai/molis-work-storage';
import type { TeamDraft } from './team-recovery-drafts.js';

const invalid = () => new ActionError('actions.input_invalid', 'Invalid collaborative draft', { text_key: 'common.error.invalid' });
const scope = ' WHERE actor=? AND plugin=? AND install=? AND project=? AND room=?';
function spans(raw: unknown): RealtimeDraftSpan[] {
  if (!Array.isArray(raw)) throw invalid();
  return raw.map(span => {
    if (!isRecord(span) || typeof span.field !== 'string' || !span.field || typeof span.from !== 'number'
      || !Number.isSafeInteger(span.from) || span.from < 0 || typeof span.text !== 'string' || !span.text) throw invalid();
    return {field: span.field, from: span.from, text: span.text};
  });
}

/** Called in the page owner's transaction. Never rewrite the payload when later edits move or remove its text. */
export function roomDraft(db: PartitionLibrary['writer'], identity: string[], raw: unknown) {
  if (raw === undefined) {
    const rows = db.prepare('SELECT op, spans FROM team_room_drafts' + scope + ' ORDER BY rowid').all(...identity);
    return {value: JSON.stringify(rows.map(row => ({op: JSON.parse(String(row.op)), spans: spans(JSON.parse(String(row.spans)))})))};
  }
  if (typeof raw !== 'string') throw invalid();
  let change: unknown;
  try { change = JSON.parse(raw); } catch { throw invalid(); }
  if (!isRecord(change)) throw invalid();
  if (typeof change.ack === 'string' && Object.keys(change).length === 1) {
    db.prepare('DELETE FROM team_room_drafts' + scope + ' AND id=?').run(...identity, change.ack);
    return {value: null};
  }
  const {append: op, edits} = change;
  if (!isRecord(op) || op.type !== 'op' || typeof op.id !== 'string' || !op.id || typeof op.ai !== 'boolean' ||
      !('value' in op) || !Array.isArray(edits)) throw invalid();
  db.prepare("INSERT INTO team_room_drafts VALUES (?,?,?,?,?,?,?,'[]')").run(...identity, op.id,
    JSON.stringify({type: op.type, id: op.id, value: op.value, ai: op.ai}));
  const update = db.prepare("UPDATE team_room_drafts SET spans=?" + scope + " AND id=? AND json_extract(op,'$.ai')=0");
  for (const edit of edits) {
    if (!isRecord(edit) || typeof edit.id !== 'string' || edit.id === op.id && op.ai) throw invalid();
    // A concurrent acknowledgement can only remove an existing contribution. A later adjustment never recreates it.
    update.run(JSON.stringify(spans(edit.spans)), ...identity, edit.id);
  }
  return {value: null};
}

/** Only the plugin's still-pending human ranges can cross into the person's Shelf. Never parse the team's operation body here. */
export function recoverRoomDrafts(db: PartitionLibrary['reader']): TeamDraft[] {
  const fields = new Map<string, {source: Omit<TeamDraft,'text'>; parts: RealtimeDraftSpan[]}>();
  for (const row of db.prepare("SELECT plugin,install,project,room,id,spans FROM team_room_drafts WHERE actor=? AND spans<>'[]' ORDER BY rowid").iterate(LOCAL_PERSON_ACTOR_ID)) {
    for (const span of spans(JSON.parse(String(row.spans)))) {
      const key = JSON.stringify([row.plugin,row.install,row.project,row.room,span.field]);
      let group = fields.get(key);
      if (!group) {
        const source = {owner: String(row.plugin), projectId: String(row.project),
          key: JSON.stringify([row.install,row.room,span.field,row.id]), revision: 1};
        fields.set(key, group = {source, parts: []});
      }
      group.parts.push(span);
    }
  }
  return Array.from(fields.values(), ({source, parts}) => ({
    ...source, text: parts.sort((a,b) => a.from - b.from).map(part => part.text).join(''),
  }));
}
