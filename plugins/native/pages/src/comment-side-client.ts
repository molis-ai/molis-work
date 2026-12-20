import { PAGES_PLUGIN_ID } from "./contract.js";
import { dateArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { keepDraft } from "@molis-ai/molis-work-plugin-sdk/page-drafts";
import type {} from "@molis-ai/molis-work-plugin-sdk";
import type { UiSideContext, UiPageMessage } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PagesCommentThread } from "./contract.js";
import type { CommentSideHost, CommentDraft, CommentElements, CommentOpening, CommentCommandResult, PendingCommentCommand } from "./comment-browser-types.js";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { firstCharacters, statusOf } from "./browser/dom.js";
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
  const error=(text: string)=>{q('error').textContent=text||'';q('error').hidden=!text;q('reload').hidden=!text;};
  const showFailure = (cause: unknown, retry?: () => void) => {
    q('error').hidden = false;
    q('reload').hidden = Boolean(stepOf(cause));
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
  const button=(label: string,fn: ()=>void)=>{const node=document.createElement('button');node.type='button';node.className='mw-btn mw-btn--ghost';node.textContent=label;node.addEventListener('click',fn);return node;};
  const needsSave=()=>!!context?.unsaved&&!(draft().ai&&draft().includeDraft&&draft().anchor?.kind!=='text');
  const paintDraft=()=>{
    const d=draft();if(q('draft').value!==d.body)q('draft').value=d.body;q('ai').setAttribute('aria-pressed',String(d.ai));
    if (teamDrafts) q('draft').disabled = !active;
    q('reply').hidden = !d.reply_to;
    q('reply').textContent = d.reply_to ? uiText.text('pages.comments.reply-cancel') : '';
    q('form').hidden=mode!=='comments'||!context;
    q('scope').hidden=!d.ai;q('unsaved').hidden=!context?.unsaved||!d.ai||d.anchor?.kind==='text';q('include-draft').checked=!!d.includeDraft;
    q('send').disabled=busy||needsSave()||!d.body.trim();q('send').textContent=uiText.text(needsSave()?'pages.comments.waiting-save':d.ai?'pages.comments.send-ask':'pages.comments.send');
  };
  // The reply itself is the Assistant's: started from its panel by the person's press there (PG-057), followed, retried or stopped there.
  const paintRun = () => {
    q('run').textContent = handed ? uiText.text('pages.comments.handed') : '';
  };
  const paint=()=>{
    q('threads').replaceChildren();
    for(const thread of threads){const node=button(firstCharacters((thread.anchor.kind==='text'?thread.anchor.excerpt:thread.messages.find(message=>message.author==='user')?.body)||'',36)||uiText.text('pages.comments.whole-doc'),()=>choose(thread.thread_id));node.setAttribute('aria-current',String(thread.thread_id===active));q('threads').append(node);}
    const thread=threads.find(t=>t.thread_id===active);
    q('quote').hidden=!thread&&!draft().anchor;q('quote').textContent=thread?(thread.detached?uiText.text('pages.comments.detached')+'\n':'')+thread.anchor.excerpt:draft().excerpt||context?.object_ref.title||'';
    q('locate').hidden=!thread?.anchor.mark_id||thread.detached;
    q('messages').replaceChildren();
    for(const message of thread?.messages||[]){
      const article=document.createElement('article'),head=document.createElement('div'),name=document.createElement('strong'),time=document.createElement('time'),body=document.createElement('p');
      name.textContent=uiText.text(message.author==='assistant'?'pages.comments.assistant':message.author==='annotation'?'pages.comments.annotation':'pages.comments.me');
      time.textContent=uiText.text("common.generated.formatted",{value:dateArg(message.created_at,"time")});time.dateTime=message.created_at;
      body.textContent=message.body;head.append(name,time,button(uiText.text('pages.comments.reply'),()=>{draft().reply_to=message.message_id;persistComment();paintDraft();q('draft').focus();}));article.append(head,body);q('messages').append(article);
    }
    if(!thread){const hint=document.createElement('p');hint.textContent=uiText.text(loaded!==context?.object_ref.id?'pages.comments.loading':'pages.comments.hint');q('messages').append(hint);}
    paintDraft();paintRun();
  };
  const choose=(id: string)=>{active=id;rememberActive();handed=false;paint();void restoreComment();};
  const fresh=(markId: string|null,excerpt?: string)=>{handed=false;active=crypto.randomUUID();rememberActive();draft().anchor=markId?{kind:'text',mark_id:markId}:{kind:'document'};draft().excerpt=excerpt||'';persistComment();paint();};
  const applyOpening=()=>{
    if(!opening||opening.open_id===lastOpening||opening.page_id!==loaded||opening.page_id!==context?.object_ref.id)return;
    const value=opening;lastOpening=value.open_id;opening=null;mode='comments';paintMode();
    const thread=value.mark_id&&threads.find(t=>t.anchor.mark_id===value.mark_id);
    if(thread)choose(thread.thread_id);else fresh(value.mark_id,value.excerpt);
    q('draft').focus();
  };
  const load=async(signal?: AbortSignal)=>{
    if(!context)return;const id=context.object_ref.id,seq=++loadSeq;
    try{
      if (teamDrafts && !active) {
        const restored = await teamDrafts.read(activeKey(id));
        if (signal?.aborted || seq !== loadSeq || context?.object_ref.id !== id) return;
        if (!active && restored) { active = restored; paintDraft(); void restoreComment(); }
      }
      const items = await readAllPages(pagePath(id), path => request<Page<PagesCommentThread>>(path, undefined, signal), signal);
      if(signal?.aborted||seq!==loadSeq||context?.object_ref.id!==id)return;
      const top=q('discussion').scrollTop;
      threads=items;loaded=id;if(!active)active=threads[0]?.thread_id||crypto.randomUUID();rememberActive();paint();
      q('discussion').scrollTop=top;applyOpening();
    }catch(e){
      if(signal?.aborted||seq!==loadSeq||context?.object_ref.id!==id)return;
      if(statusOf(e)===403||statusOf(e)===404){threads=[];loaded=null;paint();}
      showFailure(e, () => { error(""); void load(); });
    }
  };
  q('draft').addEventListener('input',()=>{const d=draft(),area=q('draft');d.body=area.value;q('send').disabled=busy||needsSave()||!d.body.trim();delete d.message_id;d.request_id=crypto.randomUUID();persistComment();});
  q('ai').addEventListener('click',()=>{draft().ai=!draft().ai;persistComment();paintDraft();});
  q('include-draft').addEventListener('change',()=>{draft().includeDraft=q('include-draft').checked;persistComment();paintDraft();});
  q('reload').addEventListener('click',()=>{error('');void load();if(mode==='notes')void notes();});
  q('new').addEventListener('click',()=>{fresh(null);q('draft').focus();});
  q('reply').addEventListener('click',()=>{draft().reply_to=null;persistComment();paintDraft();});
  q('form').addEventListener('submit',event=>{event.preventDefault();void send();});
  q('draft').addEventListener('keydown',event=>{if(!event.isComposing&&event.key==='Enter'&&(event.metaKey||event.ctrlKey)){event.preventDefault();void send();}});
  const send=async()=>{
    if(busy||!context||needsSave()||!draft().body.trim())return;
    const id=context.object_ref.id,title=context.object_ref.title,threadId=active,d={...draft()},before=draftKey();busy=true;handed=false;paintRun();paintDraft();error('');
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
      if(savedDraft(before)?.request_id===d.request_id)delete saved[before];persist();if(before===draftKey()){await load();paintDraft();}
    }catch(e){if(before===draftKey()){showFailure(e);if(d.message_id)await load();}}
    finally{busy=false;if(context)paintDraft();}
  };
  const commands=new Map<string,PendingCommentCommand>();
  // Asked under the current context; one the page refused as asked under an older context (nothing ran) is asked again.
  const ask=(request_id: string,waiting: PendingCommentCommand)=>{waiting.stale=false;waiting.epoch=epoch;host.messages.send({type:'molis:side-context-command',context_epoch:epoch,command:{...waiting.value,request_id}});};
  const command=(value: object)=>new Promise<CommentCommandResult>((resolve,reject)=>{
    const request_id=crypto.randomUUID(),timeout=window.setTimeout(()=>{commands.delete(request_id);reject(new Error(uiText.text('pages.comments.no-answer')));},10000);
    const waiting={resolve,reject,timeout,page:context!.object_ref.id,value,epoch};commands.set(request_id,waiting);ask(request_id,waiting);
  });
  q('locate').addEventListener('click',()=>{const thread=threads.find(t=>t.thread_id===active);if(thread)void command({kind:'focus-mark',mark_id:thread.anchor.mark_id}).catch(e=>showFailure(e));});
  const notes=async(signal?: AbortSignal,preserveDrafts=false)=>{
    const id=context?.object_ref.id,seq=++notesSeq;if(!id)return;
    try{const data=await command({kind:'notes'});if(signal?.aborted||seq!==notesSeq||context?.object_ref.id!==id||mode!=='notes')return;
      const noteKeys = data.notes.map(note => `note:${id}:${data.version}:${note.index}`);
      const stored = teamDrafts ? await Promise.all(noteKeys.map(key => teamDrafts.read(key))) : [];
      if(signal?.aborted||seq!==notesSeq||context?.object_ref.id!==id||mode!=='notes')return;
      const container=q('notes');
      if((preserveDrafts||signal)&&[...container.querySelectorAll('textarea')].some(area=>document.activeElement===area||Object.hasOwn(saved,area.dataset.draftKey!)))return;
      const top=container.scrollTop;
      container.replaceChildren();
      if(!data.notes.length){const hint=document.createElement('p');hint.textContent=uiText.text('pages.comments.no-notes');q('notes').append(hint);}
      for(const [index,note] of data.notes.entries()){
        const label=document.createElement('label'),title=document.createElement('span'),area=document.createElement('textarea');
        title.textContent=note.text||uiText.text('pages.comments.blank-block');area.className='mw-input';area.rows=2;
        const noteKey=noteKeys[index]!;
        area.value=(saved[noteKey] as string|undefined)??stored[index]??note.note;
        area.addEventListener('input',()=>{
          saved[noteKey]=area.value;
          if(!teamDrafts) { persist(); return; }
          const value = area.value;
          keepDraft([area], false);
          void teamDrafts.write(noteKey,value).then(() => {
            if(area.value===value) keepDraft([area], true);
          }, draftFailed);
        });
        area.dataset.draftKey=noteKey;
        label.append(title,area,button(uiText.text('pages.comments.save-note'),()=>{
          const submitted=area.value;
          void command({kind:'save-note',index:note.index,version:data.version,note:submitted}).then(async()=>{
            if(saved[noteKey]===submitted) delete saved[noteKey];
            if(teamDrafts) await teamDrafts.compareAndSwap(noteKey,submitted,null);
            else persist();
            return notes();
          }).catch(e=>showFailure(e));
        }),button(uiText.text('pages.comments.discuss'),()=>{void command({kind:'discuss-note',index:note.index,version:data.version}).catch(e=>showFailure(e));}));q('notes').append(label);}
      container.scrollTop=top;
    }catch(e){if(!signal?.aborted&&seq===notesSeq&&context?.object_ref.id===id)showFailure(e, () => { error(''); void notes(); });}
  };
  const paintMode=()=>{for(const node of root.querySelectorAll<HTMLElement>('[data-comment-mode]'))node.setAttribute('aria-pressed',String(node.dataset.commentMode===mode));q('discussion').hidden=mode!=='comments';q('notes').hidden=mode!=='notes';q('form').hidden=mode!=='comments'||!context;};
  for(const node of root.querySelectorAll<HTMLElement>('[data-comment-mode]'))node.addEventListener('click',()=>{mode=node.dataset.commentMode!;paintMode();if(mode==='notes')void notes(undefined,true);else void load();});
  host.messages.listen(message=>{
    const data=message as UiPageMessage & { context_epoch: number; context: UiSideContext|null; target: CommentOpening; request_id: string; object_id: string; stale?: boolean; error?: string; callId?: string; recovery?: string | null } & CommentCommandResult;
    if(data?.type==='molis:side-context'){
      if(data.context_epoch<epoch)return;const id=context?.object_ref.id,revision=context?.revision;context=data.context;epoch=data.context_epoch;
      if(context?.plugin_id!=='94020ba8-1177-4976-a21a-f2ee58b702e2')context=null;
      q('title').textContent=context?.object_ref.title||uiText.text('pages.comments.pick-doc');q('notes').hidden=!context||mode!=='notes';q('discussion').hidden=!context||mode!=='comments';q('form').hidden=!context||mode!=='comments';
      if(id!==context?.object_ref.id){notesSeq++;active=context?activePages[context.object_ref.id]||'':'';loaded=null;threads=[];handed=false;error('');q('notes').replaceChildren();if(context){paint();void load();if(mode==='notes')void notes();}}
      else if(context){paintDraft();applyOpening();for(const [request_id,waiting] of commands)if(waiting.stale&&waiting.page===context.object_ref.id)ask(request_id,waiting);
        if(mode==='notes'&&!context.unsaved&&revision!==context.revision)void notes(undefined,true);}
    }else if(data?.type==='molis:side-shown'&&data.target){
      opening=data.target;
      if(opening.page_id===context?.object_ref.id&&loaded!==opening.page_id)void load();else applyOpening();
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
