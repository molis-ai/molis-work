import { PAGES_PLUGIN_ID } from "./contract.js";
import { dateArg, icon, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { keepDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { UiSideContext, UiPageMessage } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PagesCommentThread } from "./contract.js";
import type { CommentSideHost, CommentDraft, CommentElements, CommentOpening, CommentCommandResult, PendingCommentCommand } from "./comment-browser-types.js";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { make, statusOf } from "./browser/dom.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { readAllPages } from "./browser/read-pages.js";

/** Side document client. Drafts and pending sends are keyed by project, document and thread. */
export function mountComments(host: CommentSideHost): void {
  const root=document.querySelector<HTMLElement>('[data-pages-comments]');if(!root)return;
  const q=<K extends keyof CommentElements>(name: K)=>root.querySelector('[data-comment-'+name+']') as CommentElements[K];
  const projectId=()=>typeof host.projectId==='function'?host.projectId():host.projectId;
  const keyFor=()=>'molis.pages.comments:'+projectId();
  const teamDrafts = host.drafts?.teamRecovery ? host.drafts : undefined;
  let saved: Record<string, unknown>={};
  if (!teamDrafts) try{saved=JSON.parse(localStorage.getItem(keyFor())||'{}');}catch{/* A broken local draft does not replace server comments. */}
  let context: UiSideContext|null=null, threads: readonly PagesCommentThread[]=[], handed=false, opening: CommentOpening|null=null;
  let epoch=0,active='',mode='comments',busy=false,loadSeq=0,notesSeq=0,lastOpening: string|null=null,loaded: string|null=null;
  const activePages=(saved.__active ||= {}) as Record<string,string>;
  const savedDraft=(key: string)=>saved[key] as CommentDraft|undefined;
  const activeKey = (id: string) => `pages-comment-active:${id}`;
  const commentKey = (id: string) => `form-draft:pages-comment:${id}`;
  const rememberActive=()=>{
    if(!context) return;
    const id=context.object_ref.id;
    if (activePages[id] === active) return;
    activePages[id]=active;
    if(teamDrafts) void teamDrafts.write(activeKey(id), active).catch(draftFailed);
    else persist();
  };
  const draftKey=()=>context?.object_ref.id+':'+active;
  const draft=(): CommentDraft=>savedDraft(draftKey()) ?? (saved[draftKey()]={body:'',ai:false,reply_to:null,request_id:crypto.randomUUID()});
  const persist=()=>{
    if (!teamDrafts) try{localStorage.setItem(keyFor(),JSON.stringify(saved));}catch{draftFailed();}
  };
  const serialize = ({body, ...draft}: CommentDraft) => JSON.stringify({fields:{body}, original:{body:""}, draft});
  const persistComment = () => {
    if (!teamDrafts) { persist(); return; }
    if (!context || !active) return;
    const id = draftKey(), value = serialize(draft()), area = q('draft');
    keepDraft([area], false);
    void teamDrafts.write(commentKey(id), value).then(() => {
      if (id === draftKey() && value === serialize(draft())) keepDraft([area], true);
    }, draftFailed);
  };
  const restoreComment = async () => {
    if (!teamDrafts || !context || !active) return;
    const id = draftKey(), before = serialize(draft());
    try {
      const raw = await teamDrafts.read(commentKey(id));
      if (!raw || draftKey() !== id || serialize(draft()) !== before) return;
      const value = JSON.parse(raw) as {fields?: {body?: string}; draft?: Omit<CommentDraft, "body">};
      if (typeof value.fields?.body !== "string" || typeof value.draft?.request_id !== "string") return;
      saved[id] = {...value.draft, body: value.fields.body};
      paintDraft();
      keepDraft([q('draft')], true);
    } catch { draftFailed(); }
  };
  const error = (text: string) => {
    q('error').textContent = text;
    q('error').hidden = !text;
    q('failure').hidden = !text;
    q('reload').hidden = true;
  };
  const showFailure = (cause: unknown, retry?: () => void) => {
    q('error').hidden = false;
    q('failure').hidden = false;
    q('reload').hidden = !retry || Boolean(stepOf(cause));
    molisWorkRequest.show(q('error'), cause, uiText.text('pages.error.request'), {
      retry, check_result: () => { error(''); void load(); },
    });
  };
  const draftFailed = () => error(uiText.text('pages.comments.draft-unsaved'));
  if (teamDrafts) q('draft').name = 'body';
  const request=async<T>(address: string,body?: object,signal?: AbortSignal): Promise<T>=>{
    const url=address+(address.includes('?')?'&':'?')+'project_id='+encodeURIComponent(projectId());
    const key = body && 'request_id' in body && typeof body.request_id === 'string' ? body.request_id : undefined;
    return molisWorkRequest<T>(url,{...(body===undefined?{}:{body}),signal,key,fallback:uiText.text('pages.error.request')});
  };
  const pagePath=(id: string)=>host.pluginRoute('/pages/'+encodeURIComponent(id)+'/comments');
  const button = (label: string, fn: () => void) => {
    const node = make('button', 'mw-btn mw-btn--link');
    node.type = 'button';
    node.textContent = label;
    node.addEventListener('click', fn);
    return node;
  };
  const currentThread = () => threads.find(thread => thread.thread_id === active);
  const needsSave = () => !!context?.unsaved && !(draft().ai && draft().includeDraft && draft().anchor?.kind !== 'text');
  const paintDraft = () => {
    const d = draft(), input = q('draft'), send = q('send');
    if (input.value !== d.body) {
      input.value = d.body;
      window.molisFit?.(input);
    }
    input.disabled = !active;
    q('ai').disabled = !active;
    q('ai').setAttribute('aria-pressed', String(d.ai));
    q('replying').hidden = !d.reply_to;
    q('preview').textContent = d.reply_to
      ? currentThread()?.messages.find(message => message.message_id === d.reply_to)?.body ?? uiText.text('pages.comments.reply')
      : '';
    q('form').hidden = mode !== 'comments' || !context;
    q('scope').hidden = !d.ai;
    q('unsaved').hidden = !context?.unsaved || !d.ai || d.anchor?.kind === 'text';
    q('include-draft').checked = !!d.includeDraft;
    const waiting = needsSave();
    send.disabled = !active || busy || waiting || !d.body.trim();
    const label = uiText.text(waiting ? 'pages.comments.waiting-save' : d.ai ? 'pages.comments.send-ask' : 'pages.comments.send');
    send.setAttribute('aria-label', label);
    send.title = label + ' · ' + uiText.text('pages.comments.send-hint');
    q('shortcut').textContent = uiText.text(waiting ? 'pages.comments.waiting-save' : 'pages.comments.send-hint');
    q('shortcut').setAttribute('data-waiting', String(waiting));
  };
  // The person still starts the assistant reply in its own panel (PG-057).
  const paintRun = () => { q('run').textContent = handed ? uiText.text('pages.comments.handed') : ''; };
  const changeReply = (id: string | null) => {
    const d = draft();
    if (d.reply_to !== id) {
      d.reply_to = id;
      delete d.message_id;
      d.request_id = crypto.randomUUID();
      persistComment();
    }
    paintDraft();
    q('draft').focus();
  };
  const paint = () => {
    const thread = currentThread(), d = draft();
    const ready = !!context && loaded === context.object_ref.id;
    const quote = thread ? thread.anchor.kind === 'text' && thread.anchor.excerpt : d.anchor?.kind === 'text' && d.excerpt;
    q('start').hidden = !ready;
    q('start').setAttribute('data-empty', String(!threads.length && !quote));
    q('picker').hidden = !threads.length;
    q('count').textContent = String(threads.length);
    q('threads').replaceChildren();
    for (const item of threads) {
      const source = item.anchor.kind === 'text' ? item.anchor.excerpt : item.messages.find(message => message.author === 'user')?.body;
      const row = button(source || uiText.text('pages.comments.whole-doc'), () => choose(item.thread_id));
      row.setAttribute('aria-current', String(item === thread));
      row.title = row.textContent!;
      q('threads').append(row);
    }
    q('anchor').hidden = !quote;
    q('quote').textContent = quote || '';
    q('detached').hidden = !thread?.detached;
    q('locate').hidden = !thread?.anchor.mark_id || thread.detached;
    const messages = q('messages');
    messages.replaceChildren();
    const originals = new Map<string, string>();
    for (const message of thread?.messages ?? []) {
      const article = document.createElement('article'), head = document.createElement('header');
      const name = document.createElement('strong'), time = document.createElement('time'), body = document.createElement('p');
      name.textContent = uiText.text(message.author === 'assistant' ? 'pages.comments.assistant'
        : message.author === 'annotation' ? 'pages.comments.annotation' : 'pages.comments.me');
      time.textContent = uiText.text('common.generated.formatted', { value: dateArg(message.created_at, 'time') });
      time.dateTime = message.created_at;
      head.append(name, time, button(uiText.text('pages.comments.reply'), () => changeReply(message.message_id)));
      article.append(head);
      const original = message.reply_to && originals.get(message.reply_to);
      if (original) {
        const ref = document.createElement('blockquote');
        ref.textContent = original;
        ref.title = original;
        article.append(ref);
      }
      originals.set(message.message_id, message.body);
      body.textContent = message.body;
      article.append(body);
      messages.append(article);
    }
    if (!ready && q('failure').hidden) messages.textContent = uiText.text('pages.comments.loading');
    paintDraft();
    paintRun();
  };
  const choose = (id: string) => {
    active = id;
    handed = false;
    rememberActive();
    q('picker').open = false;
    paint();
    q('discussion').scrollTop = 0;
    q('picker').querySelector('summary')?.focus();
    void restoreComment();
  };
  const fresh = (markId: string | null, excerpt?: string) => {
    if (!context) return;
    // Reopening a target resumes its unsent draft. A posted thread (including its pending reply) is never a new comment.
    const prefix = context.object_ref.id + ':';
    const posted = new Set(threads.map(thread => prefix + thread.thread_id));
    const pending = Object.keys(saved).find(key => {
      if (!key.startsWith(prefix) || key === prefix || posted.has(key)) return false;
      const item = savedDraft(key);
      return item && !item.message_id && !item.reply_to && (item.anchor?.mark_id ?? null) === markId;
    });
    active = pending ? pending.slice(prefix.length) : crypto.randomUUID();
    handed = false;
    draft().anchor = markId ? { kind: 'text', mark_id: markId } : { kind: 'document' };
    draft().excerpt = excerpt ?? '';
    rememberActive();
    persistComment();
    q('picker').open = false;
    q('discussion').scrollTop = 0;
    paint();
  };
  const applyOpening = () => {
    if (!opening || opening.page_id !== loaded || opening.page_id !== context?.object_ref.id) return;
    const { mark_id, excerpt } = opening;
    opening = null;
    mode = 'comments';
    paintMode();
    const thread = mark_id && threads.find(t => t.anchor.mark_id === mark_id);
    if (thread) choose(thread.thread_id);
    else fresh(mark_id, excerpt);
    q('draft').focus();
  };
  const load=async(signal?: AbortSignal)=>{
    if(!context)return;const id=context.object_ref.id,seq=++loadSeq;
    try{
      if (teamDrafts && !active) {
        const restored = await teamDrafts.read(activeKey(id));
        if (signal?.aborted || seq !== loadSeq || context?.object_ref.id !== id) return;
        if (!active && restored) { active = restored; await restoreComment(); }
      }
      const items = await readAllPages(pagePath(id), path => request<Page<PagesCommentThread>>(path, undefined, signal), signal);
      if(signal?.aborted||seq!==loadSeq||context?.object_ref.id!==id)return;
      const top=q('discussion').scrollTop;
      threads=items;loaded=id;if(!active)active=threads[0]?.thread_id||crypto.randomUUID();rememberActive();paint();
      q('discussion').scrollTop=top;applyOpening();
    }catch(e){
      if(signal?.aborted||seq!==loadSeq||context?.object_ref.id!==id)return;
      showFailure(e, () => { error(""); void load(); });
      if (statusOf(e) === 403 || statusOf(e) === 404 || !loaded) { threads = []; loaded = null; paint(); }
    }
  };
  q('draft').addEventListener('input',()=>{const d=draft(),area=q('draft');d.body=area.value;q('send').disabled=busy||needsSave()||!d.body.trim();delete d.message_id;d.request_id=crypto.randomUUID();persistComment();});
  q('ai').addEventListener('click',()=>{draft().ai=!draft().ai;persistComment();paintDraft();});
  q('include-draft').addEventListener('change',()=>{draft().includeDraft=q('include-draft').checked;persistComment();paintDraft();});
  q('reload').addEventListener('click',()=>{error('');void load();if(mode==='notes')void notes();});
  q('new').addEventListener('click',()=>{fresh(null);q('draft').focus();});
  q('reply').addEventListener('click', () => changeReply(null));
  q('form').addEventListener('submit',event=>{event.preventDefault();void send();});
  q('draft').addEventListener('keydown',event=>{if(!event.isComposing&&event.keyCode!==229&&event.key==='Enter'&&(event.metaKey||event.ctrlKey)){event.preventDefault();void send();}});
  const send=async()=>{
    if (busy || !active || !context || needsSave() || !draft().body.trim()) return;
    busy = true;
    try {
      if (window.molisBusy) await window.molisBusy(q('send'), submit);
      else await submit();
    } finally {
      busy = false;
      if (context) paintDraft();
    }
  };
  const submit = async () => {
    if (!context) return;
    const id=context.object_ref.id,title=context.object_ref.title,threadId=active,d={...draft()},before=draftKey();handed=false;paintRun();paintDraft();error('');
    const expected = teamDrafts ? serialize(d) : null;
    try{
      const snapshot=d.ai&&d.includeDraft&&context.unsaved?await command({kind:'draft'}):null;
      const offer=d.ai?{message_id:crypto.randomUUID(),purpose:'suggest',source:{surface:PAGES_PLUGIN_ID},
        object:{kind:'pages_document',id,title},text:d.body,thread:{thread_id:threadId,message_id:d.message_id||'',...(snapshot?{draft:{text:snapshot.text,revision:String(snapshot.version)}}:{})}}:null;
      if(!d.message_id){const data=await request<{thread: PagesCommentThread}>(pagePath(id),{thread_id:threadId,request_id:d.request_id,body:d.body,
        ...(d.reply_to?{reply_to:d.reply_to}:{}),anchor:d.anchor?.kind==='text'?{...d.anchor,excerpt:d.excerpt||''}:d.anchor||{kind:'document'}});
        d.message_id=data.thread.messages.find(m=>m.request_id===d.request_id)!.message_id;if(savedDraft(before)?.request_id===d.request_id)savedDraft(before)!.message_id=d.message_id;persist();
        if(teamDrafts) void teamDrafts.compareAndSwap(commentKey(before), expected, null).catch(draftFailed);
      }
      // Handed to the Assistant, which offers 「让助理回复」; the page cannot start the reply itself (PG-057).
      if(offer){offer.thread.message_id=d.message_id;
        window.dispatchEvent(new CustomEvent('molis:assistant-message',{detail:offer}));
        if(before===draftKey())handed=true;}
      if(savedDraft(before)?.request_id===d.request_id)delete saved[before];persist();
      if (before === draftKey()) {
        paintDraft();
        await load();
        if (before === draftKey()) q('discussion').scrollTop = q('discussion').scrollHeight;
      }
    }catch(e){if(before===draftKey()){showFailure(e);if(d.message_id)await load();}}

  };
  const commands=new Map<string,PendingCommentCommand>();
  // Asked under the current context; one the page refused as asked under an older context (nothing ran) is asked again.
  const ask=(request_id: string,waiting: PendingCommentCommand)=>{waiting.stale=false;waiting.epoch=epoch;host.messages.send({type:'molis:side-context-command',context_epoch:epoch,command:{...waiting.value,request_id}});};
  const command=(value: object)=>new Promise<CommentCommandResult>((resolve,reject)=>{
    const request_id=crypto.randomUUID(),timeout=window.setTimeout(()=>{commands.delete(request_id);reject(new Error(uiText.text('pages.comments.no-answer')));},10000);
    const waiting={resolve,reject,timeout,page:context!.object_ref.id,value,epoch};commands.set(request_id,waiting);ask(request_id,waiting);
  });
  q('locate').addEventListener('click',()=>{const thread=threads.find(t=>t.thread_id===active);if(thread)void command({kind:'focus-mark',mark_id:thread.anchor.mark_id}).catch(e=>showFailure(e));});
  const notes = async (signal?: AbortSignal, preserveDrafts = false) => {
    const id = context?.object_ref.id, seq = ++notesSeq, container = q('notes');
    if (!id) return;
    const current = () => !signal?.aborted && seq === notesSeq && context?.object_ref.id === id && mode === 'notes';
    try {
      const data = await command({ kind: 'notes' });
      if (!current()) return;
      // A save advances the version of the entire document. Other drafts belong to their own top-level blocks.
      const noteKeys = data.notes.map(note => `note:${id}:${note.blockId}`);
      const stored = teamDrafts ? await Promise.all(noteKeys.map(key => teamDrafts.read(key))) : [];
      if (!current()) return;
      if ((preserveDrafts || signal) && container.querySelector('textarea:focus')) return;
      const top = container.scrollTop;
      container.replaceChildren();
      if (!data.notes.length) {
        const empty = make('div', 'pages-comment-empty');
        empty.innerHTML = icon('note');
        const title = document.createElement('strong'), hint = document.createElement('p');
        title.textContent = uiText.text('pages.comments.no-notes');
        hint.textContent = uiText.text('pages.comments.note-hint');
        empty.append(title, hint);
        container.append(empty);
      }
      for (const [index, note] of data.notes.entries()) {
        const row = document.createElement('article'), label = document.createElement('label');
        const title = document.createElement('span'), area = make('textarea', 'mw-input');
        title.textContent = note.text || uiText.text('pages.comments.blank-block');
        area.rows = 2;
        const noteKey = noteKeys[index]!;
        area.dataset.fit = '';
        area.value = (saved[noteKey] as string | undefined) ?? stored[index] ?? note.note;
        const discuss = button(uiText.text('pages.comments.discuss'), () => {
          void command({ kind: 'discuss-note', index: note.index, version: data.version })
            .catch(e => { if (context?.object_ref.id === id) showFailure(e); });
        });
        const saveNote = async () => {
          const submitted = area.value;
          error('');
          await command({ kind: 'save-note', index: note.index, version: data.version, note: submitted });
          if (saved[noteKey] === submitted) delete saved[noteKey];
          if (teamDrafts) await teamDrafts.compareAndSwap(noteKey, submitted, null);
          else persist();
          if (context?.object_ref.id === id && mode === 'notes') await notes();
        };
        const save = button(uiText.text('pages.comments.save-note'), () => {
          const work = window.molisBusy ? window.molisBusy(save, saveNote) : saveNote();
          void work.catch(e => { if (context?.object_ref.id === id) showFailure(e); });
        });
        save.className = 'mw-btn mw-btn--secondary mw-btn--sm';
        save.disabled = area.value === note.note;
        area.addEventListener('input', () => {
          const changed = area.value !== note.note;
          save.disabled = !changed || save.hasAttribute('aria-busy');
          if (changed) saved[noteKey] = area.value;
          else delete saved[noteKey];
          if (!teamDrafts) { persist(); return; }
          const value = area.value;
          keepDraft([area], false);
          void teamDrafts.write(noteKey, changed ? value : null).then(() => {
            if (area.value === value) keepDraft([area], true);
          }, draftFailed);
        });
        const actions = document.createElement('footer');
        actions.append(discuss, save);
        label.append(title, area);
        row.append(label, actions);
        container.append(row);
      }
      container.scrollTop = top;
    } catch (e) {
      if (current()) showFailure(e, () => { error(''); void notes(); });
    }
  };
  const paintMode = () => {
    for (const node of root.querySelectorAll<HTMLElement>('[data-comment-mode]')) {
      node.setAttribute('aria-pressed', String(node.dataset.commentMode === mode));
    }
    q('discussion').hidden = mode !== 'comments' || !context;
    q('notes').hidden = mode !== 'notes' || !context;
    q('form').hidden = mode !== 'comments' || !context;
  };
  for (const node of root.querySelectorAll<HTMLElement>('[data-comment-mode]')) node.addEventListener('click', () => {
    if (mode === node.dataset.commentMode) return;
    // A manual choice wins over an editor opening still waiting for its thread list.
    opening = null;
    mode = node.dataset.commentMode!;
    paintMode();
    error('');
    if (mode === 'notes') void notes(undefined, true);
    else void load();
  });
  host.messages.listen(message=>{
    const data=message as UiPageMessage & { context_epoch: number; context: UiSideContext|null; target: CommentOpening; request_id: string; object_id: string; stale?: boolean; error?: string; callId?: string; recovery?: string | null } & CommentCommandResult;
    if(data?.type==='molis:side-context'){
      if (data.context_epoch < epoch) return;
      const id = context?.object_ref.id, revision = context?.revision;
      context = data.context;
      epoch = data.context_epoch;
      if (context?.plugin_id !== PAGES_PLUGIN_ID || context.object_ref.kind !== 'pages_document') context = null;
      q('title').textContent = context?.object_ref.title || uiText.text('pages.comments.pick-doc');
      q('title').title = q('title').textContent!;
      paintMode();
      if (id !== context?.object_ref.id) {
        loadSeq++;
        notesSeq++;
        q('picker').open = false;
        active = context ? activePages[context.object_ref.id] || '' : '';
        loaded = null;
        threads = [];
        handed = false;
        error('');
        q('notes').replaceChildren();
        if (context) {
          paint();
          void load();
          if (mode === 'notes') void notes();
        }
      }
      else if(context){paintDraft();applyOpening();for(const [request_id,waiting] of commands)if(waiting.stale&&waiting.page===context.object_ref.id)ask(request_id,waiting);
        if(mode==='notes'&&!context.unsaved&&revision!==context.revision)void notes(undefined,true);}
    }else if(data?.type==='molis:side-shown'&&data.target){
      // The shell republishes the same target with later context updates.
      if (data.target.open_id === lastOpening) return;
      opening = data.target;
      lastOpening = opening.open_id;
      if (opening.page_id === context?.object_ref.id && loaded !== opening.page_id) void load();
      else applyOpening();
    }
    else if(data?.type==='molis:side-context-result'){
      const waiting=commands.get(data.request_id);if(!waiting||waiting.page!==data.object_id)return;
      if(data.stale){if(waiting.epoch<epoch)ask(data.request_id,waiting);else waiting.stale=true;return;}
      commands.delete(data.request_id);clearTimeout(waiting.timeout);data.error?waiting.reject(Object.assign(new Error(data.error), { callId: data.callId, recovery: data.recovery })):waiting.resolve(data);
    }
  });
  const scope=host.mountPluginClient?.(root);
  const off=host.onRefresh?.(async ({signal,target})=>{
    const id=context?.object_ref.id;
    if(!id||signal.aborted)return;
    if(target?.topics&&!target.topics.some(topic=>topic==='self'||topic==='view:comments'))return;
    if(target?.subjects&&!target.subjects.some(subject=>subject.kind==='pages_document'&&subject.id===id))return;
    if(mode==='comments')await load(signal);
    else {
      loaded=null;
      if(!target?.topics||target.topics.includes('self'))await notes(signal);
    }
  });
  if(off)scope?.own(off);
  host.messages.send({type:'molis:side-ready'});
}
