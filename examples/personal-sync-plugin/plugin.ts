import { bindOwnerPluginAction, openPrivateSyncDocument, createSyncJsonContent, defineErrorCodes, definePlugin, objectSchema, type PluginStartContext, type SyncDocument } from '@molis-ai/molis-work-plugin-sdk';

type Note = { text: string; attachment: string | null };
type Data = { notes: Record<string, Note> };
// R8 catalog: the author's private KV key, dictionary and conflict protocol are the same for actions and sync.
const notesCollection = {
  id: 'notes', title: '笔记与附件', schema_version: 1, requires: [],
  private_document: { storage_key: 'notes:v1', records: 'notes' },
  adapter: { projection: 'owner', conflict: 'keep-both', availability: 'active' },
} as const;
const errors = defineErrorCodes('sample_notes', { invalid: 'invalid', unavailable: 'unavailable' });
function noteKey(key:string):void {if(!/^[a-z0-9-]{1,80}$/.test(key))throw errors.invalid('笔记标识无效');}
function attachmentReference(value: unknown): { digest: string; size: number } | null {
  if (value === null) return null;
  if (!value || typeof value !== 'object' || !('digest' in value) || typeof value.digest !== 'string' || !('size' in value) || typeof value.size !== 'number') throw errors.invalid('笔记附件引用无效');
  return { digest: value.digest, size: value.size };
}
function note(value: unknown): Note {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).sort().join(',') !== 'attachment,text'
    || !('text' in value) || typeof value.text !== 'string' || !('attachment' in value)
    || (value.attachment !== null && (typeof value.attachment !== 'string' || !value.attachment || Buffer.from(value.attachment, 'base64').toString('base64') !== value.attachment))) throw errors.invalid('笔记内容无效');
  return value as Note;
}

const noteSchema={anyOf:[{type:'null'},{type:'object',properties:{text:{type:'string',maxLength:100000},attachment:{type:['string','null'],maxLength:140000000}},required:['text','attachment']}]};
const idSchema={type:'string',pattern:'^[a-z0-9-]{1,80}$'};
const readAction={capability_id:'com.example.personal-notes.read',operation:'query' as const,action:{title:'读取个人笔记',description:'读取当前用户 Home 中的完整笔记与附件。',kind:'query' as const,effect:'read' as const,scope:'home' as const,audiences:['user' as const],permissions:['storage:private'],subject_kinds:[],input_schema:objectSchema({id:idSchema}),output_schema:objectSchema({value:noteSchema})}};
const changeAction={capability_id:'com.example.personal-notes.change',operation:'command' as const,action:{title:'保存个人笔记',description:'保存或删除笔记（本机后写胜出并回传旧值供一键撤销，不以单人 CAS 阻断本机保存；正文与同步日志原子提交）。',kind:'operation' as const,effect:'local_write' as const,scope:'home' as const,audiences:['user' as const],permissions:['storage:private'],subject_kinds:[],input_schema:objectSchema({id:idSchema,value:noteSchema}),output_schema:objectSchema({saved:{const:true},previous:noteSchema})}};

/** Author code imports only public contracts/SDK. No Host branch, DB schema or Cloudflare request. */
export function createPersonalNotesSample() {
  let document: SyncDocument<Data> | undefined;
  const definition = definePlugin({
    manifest: { plugin_uuid: '8d799bc6-28ff-4709-879d-e8b8f6207a51',
      name: '个人同步笔记样例', kind: 'app', publisher: { publisher_id: 'sample-author' },
      entrypoints: [{ deployment: 'local', entrypoint: './plugin.js' }], permissions: [{ permission: 'storage:private', reason: '保存笔记和原子同步日志' }],
      capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
      actions:[readAction,changeAction],
      sync: { protocol_version: 1, collections: [notesCollection] } },
    async start(context: PluginStartContext) {
      const storage = context.services?.storage, scope = context.sync;
      if (!storage?.compareAndSet || !scope) throw errors.unavailable('样例需要个人空间与原子私人存储');
      const authorize = () => { scope.assertActive(); context.requireGrant('storage:private'); };
      const documentRules = { authorizeKey: noteKey, validateValue: note };
      const current = openPrivateSyncDocument<'notes', Note>(context, notesCollection.private_document, documentRules);
      document = current;
      return { kind: 'app' as const, actions:[
        bindOwnerPluginAction(context,readAction,(input:unknown)=>{const {id}=input as {id:string};noteKey(id);const data=current.read();return {value:Object.hasOwn(data.notes,id)?data.notes[id]:null};}),
        bindOwnerPluginAction(context,changeAction,(input:unknown)=>{const {id,value}=input as {id:string;value:unknown};noteKey(id);const saved=value===null?null:note(value);let previous:Note|null=null;current.update(data=>{previous=Object.hasOwn(data.notes,id)?structuredClone(data.notes[id]):null;if(saved===null)delete data.notes[id];else data.notes[id]=structuredClone(saved);});return {saved:true,previous};}),
      ], syncProjections: { [notesCollection.id]: { document: documentRules,
        content: createSyncJsonContent({ spaceId: scope.spaceId, authorize,
          project(_key, value, put) { if (value === null) return null; const item = note(value); return { text: item.text, attachment: item.attachment === null ? null : put(Buffer.from(item.attachment, 'base64')) }; },
          async restore(_key, value, read) {
            if (value === null) return null;
            if (!value || typeof value !== 'object' || !('text' in value) || !('attachment' in value)) throw errors.invalid('笔记附件清单无效');
            const ref = attachmentReference(value.attachment);
            return note({ text: value.text, attachment: ref === null ? null : Buffer.from(await read({ digest: ref.digest, size: ref.size })).toString('base64') });
          },
        }) } } };
    },
  });
  return { definition,
    edit(key: string, value: Note | null) { if (!document) throw errors.unavailable('插件尚未启动'); noteKey(key); document.update(data => { if (value === null) delete data.notes[key]; else data.notes[key] = note(value); }); },
    read() { if (!document) throw errors.unavailable('插件尚未启动'); return document.read(); },
  };
}

/** The distributed entry is a normal PluginDefinition, with all handlers capturing their own activation. */
export default createPersonalNotesSample().definition;
