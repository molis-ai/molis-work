import { bindOwnerPluginAction, createActionDefinition, localizeManifestActions, localizeManifestPermissions, openPrivateSyncDocument, createSyncJsonContent, defineErrorCodes, definePlugin, objectSchema, type InferActionInput, type PluginStartContext, type SyncDocument } from '@molis-ai/molis-work-plugin-sdk';

type Note = { text: string; attachment: string | null };
type Data = { notes: Record<string, Note> };
// The author's private KV key, dictionary and conflict protocol are shared by actions and sync.
const notesCollection = {
  id: 'notes', title: 'Notes and attachments', schema_version: 1, requires: [],
  private_document: { storage_key: 'notes:v1', records: 'notes' },
  adapter: { projection: 'owner', conflict: 'keep-both', availability: 'active' },
} as const;
const errors = defineErrorCodes('sample_notes', { invalid: 'invalid', unavailable: 'unavailable' });
function noteKey(key:string):void {if(!/^[a-z0-9-]{1,80}$/.test(key))throw errors.invalid('Invalid note key', { key: 'common.error.invalid' });}
function attachmentReference(value: unknown): { digest: string; size: number } | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || !('digest' in value) || typeof value.digest !== 'string' || !('size' in value) || typeof value.size !== 'number') throw errors.invalid('Invalid note attachment reference', { key: 'common.error.invalid' });
  return { digest: value.digest, size: value.size };
}
// Validate canonical base64 in 64 KiB (multiple-of-4) chunks to avoid doubling memory on large attachments.
const BASE64_CHUNK = 65_536;
function isCanonicalBase64(value: string): boolean {
  if (!value || value.length % 4 !== 0) return false;
  for (let offset = 0; offset < value.length; offset += BASE64_CHUNK) {
    const chunk = value.slice(offset, offset + BASE64_CHUNK);
    const isLast = offset + BASE64_CHUNK >= value.length;
    if (!isLast && chunk.includes('=')) return false;
    if (Buffer.from(chunk, 'base64').toString('base64') !== chunk) return false;
  }
  return true;
}
function note(value: unknown): Note {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'attachment,text'
    || !('text' in value) || typeof value.text !== 'string' || !('attachment' in value)
    || (value.attachment !== null && (typeof value.attachment !== 'string' || !isCanonicalBase64(value.attachment)))) throw errors.invalid('Invalid note content', { key: 'common.error.invalid' });
  return value as Note;
}

// What an action takes is written once, in its schema; the handler's input type is read from it.
const noteSchema = { anyOf: [{ type: 'null' }, { type: 'object', properties: { text: { type: 'string', maxLength: 100000 }, attachment: { type: ['string', 'null'], maxLength: 140000000 } }, required: ['text', 'attachment'] }] } as const;
const idSchema = { type: 'string', pattern: '^[a-z0-9-]{1,80}$' } as const;
const readInput = objectSchema({ id: idSchema }), changeInput = objectSchema({ id: idSchema, value: noteSchema });
const readAction = createActionDefinition<InferActionInput<typeof readInput>, { value: Note | null }>('com.example.personal-notes.read', 'query', {
  owner_only: true,
  title: 'Read personal note', description: 'Read a complete note and attachment from the current person’s Home.',
  scope: 'home', audiences: ['user'], permissions: ['storage:private'], subject_kinds: [], input_schema: readInput, output_schema: objectSchema({ value: noteSchema }) });
const changeAction = createActionDefinition<InferActionInput<typeof changeInput>, { saved: true; previous: Note | null }>('com.example.personal-notes.change', 'local_write', {
  owner_only: true,
  title: 'Save personal note', description: 'Save or delete a note (local last-write-wins returning previous for one-click undo; commits body and sync log atomically).',
  scope: 'home', audiences: ['user'], permissions: ['storage:private'], subject_kinds: [], input_schema: changeInput, output_schema: objectSchema({ saved: { const: true }, previous: noteSchema }) });

/** Author code imports only public contracts/SDK. No Host branch, DB schema or Cloudflare request. */
export function createPersonalNotesSample() {
  let document: SyncDocument<Data> | undefined;
  const definition = definePlugin({
    manifest: { plugin_uuid: '8d799bc6-28ff-4709-879d-e8b8f6207a51',
      name: 'Personal sync notes sample',
      name_text: { key: 'syncnotes.name' },
      publisher: { publisher_id: 'sample-author' },
      entrypoints: [{ deployment: 'local', entrypoint: './plugin.js' }],
      permissions: localizeManifestPermissions(
        [{ permission: 'storage:private', reason: 'Save notes and atomic sync logs' }],
        { 'storage:private': { reason: 'Save notes and atomic sync logs', key: 'syncnotes.permission.storage-private' } },
      ),
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] },
      ui: { contributions: [], locales: { default: 'en', available: ['en', 'zh', 'ja'], text_prefix: 'syncnotes' } },
      actions: localizeManifestActions([readAction, changeAction], {
        'com.example.personal-notes.read': ['syncnotes.action.read.title', 'syncnotes.action.read.description'],
        'com.example.personal-notes.change': ['syncnotes.action.change.title', 'syncnotes.action.change.description'],
      }),
      sync: { protocol_version: 1, collections: [notesCollection] } },
    async start(context: PluginStartContext) {
      const storage = context.services?.storage, scope = context.sync;
      if (!storage?.compareAndSet || !scope) throw errors.unavailable('Personal notes require personal space and atomic private storage', { key: 'common.error.unavailable' });
      const authorize = () => { scope.assertActive(); context.requireGrant('storage:private'); };
      const documentRules = { authorizeKey: noteKey, validateValue: note };
      const current = openPrivateSyncDocument<'notes', Note>(context, notesCollection.private_document, documentRules);
      document = current;
      return { actions:[
        bindOwnerPluginAction(context, readAction, ({ id }) => { const data = current.read(); return { value: Object.hasOwn(data.notes, id) ? data.notes[id]! : null }; }),
        bindOwnerPluginAction(context, changeAction, ({ id, value }) => {
          const saved = value === null ? null : note(value);
          let previous = null as Note | null;
          current.update(data => {
            previous = Object.hasOwn(data.notes, id) ? structuredClone(data.notes[id]!) : null;
            if (saved === null) delete data.notes[id]; else data.notes[id] = structuredClone(saved);
          });
          return { saved: true as const, previous };
        }),
      ], syncProjections: { [notesCollection.id]: { document: documentRules,
        content: createSyncJsonContent({ spaceId: scope.spaceId, authorize,
          project(_key, value, put) { if (value === null) return null; const item = note(value); return { text: item.text, attachment: item.attachment === null ? null : put(Buffer.from(item.attachment, 'base64')) }; },
          async restore(_key, value, read) {
            if (value === null) return null;
            if (!value || typeof value !== 'object' || !('text' in value) || !('attachment' in value)) throw errors.invalid('Invalid note attachment list', { key: 'common.error.invalid' });
            const ref = attachmentReference(value.attachment);
            return note({ text: value.text, attachment: ref === null ? null : Buffer.from(await read({ digest: ref.digest, size: ref.size })).toString('base64') });
          },
        }) } } };
    },
  });
  return { definition,
    edit(key: string, value: Note | null) { if (!document) throw errors.unavailable('Personal notes have not started', { key: 'common.error.unavailable' }); noteKey(key); document.update(data => { if (value === null) delete data.notes[key]; else data.notes[key] = note(value); }); },
    read() { if (!document) throw errors.unavailable('Personal notes have not started', { key: 'common.error.unavailable' }); return document.read(); },
  };
}

/** The distributed entry is a normal PluginDefinition, with all handlers capturing their own activation. */
export default createPersonalNotesSample().definition;
