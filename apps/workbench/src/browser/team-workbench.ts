import type { TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import { readBase64 } from "./browser-utils.js";
import { openPageDialog } from "./page-dialog.js";
import { subscribeShellEvents } from "./shell-event-stream.js";

type Item = {
  item: string; revision: number; title: string; content?: string; kind: string;
  replaces?: {item:string;operationId:string}; source?: string; operationId?: string; updated?: number; trashed?: number; delivery?: string;
};
interface Desk { id: string; name: string; total: number; archived: number | null; updated: number }
interface Index {
  member: string; owner: boolean; desks: Desk[];
  recipients: { name: string; userId: string; membershipId: string }[];
  pending: { id: string; name: string; desk?: string; item?: string; to?: string }[];
  notices: { name: string; action: string; created: number }[];
}
type Data = Record<string, unknown>;
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, label = "", cls = "") => {
  const el = document.createElement(tag);
  el.textContent = label;
  el.className = cls;
  return el;
};
const muted = (s: string) => node("p", s, "mw-muted");
const when = (unix: number) => globalThis.format.date(new Date(unix * 1000).toISOString(), "datetime");

export function askTeam(body: { requestId: string; prompt: string; track: string; teamId?: string; projectId?: string; source?: string }, signal: AbortSignal) {
  return molisWorkRequest<{ label: string; text: string; truncated?: boolean }>("/api/team-ai", {
    method: "POST", body, key: body.requestId, signal, waitOnQuit: false,
  });
}

export async function teamDestination(signal: AbortSignal) {
  const view=await molisWorkRequest<{current:{teamId?:string};status?:TeamSpaceStatus;teams:{name:string;space:{teamId?:string}}[]}>("/api/spaces?view=teams",{signal});
  const id=view.current.teamId;
  if(!id||!view.status||view.status.teamId!==id)throw new Error(globalThis.t.text("workbench.desk.failed"));
  const name=view.teams.find(team=>team.space.teamId===id)?.name || id;
  return {id,name,status:view.status};
}

/** Only the person deciding to save needs to know who else will see it. */
export function teamSaveNotice(status: TeamSpaceStatus) {
  return status.role === "OWNER" ? "" : globalThis.t.text("workbench.desk.save-visibility");
}

const types = ["image/jpeg","image/png","image/webp","text/plain","text/csv","text/markdown"];
export async function importTeamFile(file:File, signal:AbortSignal) {
  const t=globalThis.t.text.bind(globalThis.t);
  if(file.size>300000 || !types.includes(file.type)) return t("workbench.desk.limit");
  const {id,name,status}=await teamDestination(signal);
  const title=t("workbench.desk.import");
  const body=[t("workbench.desk.confirm",{title:file.name,name}),teamSaveNotice(status)].filter(Boolean).join("\n");
  if (await openPageDialog({title,body,confirmLabel:title},{signal})!==true) return "";
  const item=crypto.randomUUID();
  const result=await molisWorkRequest<{accepted?:boolean;pending?:boolean}>("/api/team-workbench",{
    method:"POST",signal,key:crypto.randomUUID(),body:{action:"save",teamId:id,member:status.membershipId,workbenchEpoch:status.workbenchEpoch,
      operationId:crypto.randomUUID(),revision:0,kind:"attachment",title:file.name,content:JSON.stringify({type:file.type,bytes:await readBase64(file)}),item},
  });
  return result.accepted?t("workbench.desk.saved"):t("workbench.desk.pending");
}

function workbench(teamId: string, state: TeamSpaceStatus, signal: AbortSignal, manage: boolean, name?:string) {
  const t = globalThis.t.text.bind(globalThis.t);
  const panel = node("details", "", "desk-panel");
  const main = node("div"), notice = node("p", "", "mw-muted");
  notice.setAttribute("role", "status");
  panel.append(node("summary", manage ? state.role === "OWNER" ? t("workbench.desk.directory") : t("workbench.desk.inbox") :
    t("workbench.desk.products")), notice, main);
  let epoch = 0, busy = false, dirty = false;
  const get = <T>(action: string, params: Record<string,string> = {}) =>
    molisWorkRequest<T>("/api/team-workbench?" + new URLSearchParams({teamId,action,...params}), {signal});
  const post = (data: Data) => {
    const operationId = data.operationId as string || crypto.randomUUID();
    return molisWorkRequest<{accepted?: boolean;pending?: boolean}>("/api/team-workbench", {
      method:"POST", key: crypto.randomUUID(), signal, body:{teamId,member:state.membershipId,workbenchEpoch:state.workbenchEpoch,...data,operationId},
    });
  };
  const current = (turn: number) => panel.open && panel.isConnected && !signal.aborted && epoch===turn;
  const failure = (e: unknown) => {
    const fallback = t("workbench.desk.failed");
    notice.textContent = typeof molisWorkRequest.text === "function" ? molisWorkRequest.text(e, fallback) : fallback;
  };
  function button(label: string, go: () => void | Promise<void>, primary=false) {
    const el = node("button", label, primary ? "mw-btn mw-btn--primary" : "mw-btn mw-btn--secondary");
    el.type="button";
    el.onclick=async()=>{
      if (busy || signal.aborted) return;
      busy=true;
      el.disabled=true;
      try { await go(); } catch(error) { if (!signal.aborted) failure(error); }
      finally { busy=false; el.disabled=false; }
    };
    return el;
  }
  function actions(...buttons: HTMLElement[]) {
    const row=node("div","","desk-actions");
    row.append(...buttons);
    return row;
  }
  function mutation(label: string, body: string, data: Data) {
    return button(label, async()=>{
      if (await openPageDialog({title:label,body,confirmLabel:label},{signal})!==true || !panel.open) return;
      await post(data);
      await load();
    });
  }
  async function write(row: Item, trashed = false) {
    const inputs=[...main.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input,textarea")].filter(field=>!field.readOnly);
    for(const field of inputs) field.readOnly=true;
    const result = await post({action:"save",item:row.item,title:row.title,kind:row.kind,revision:row.revision,
      content:row.content,trashed,operationId:row.operationId,replaces:row.replaces}).finally(()=>{
        for(const field of inputs) field.readOnly=false;
      });
    if(!result.accepted&&!result.pending)throw new Error("Work product was not accepted");
    dirty=false;
    await load(result.pending ? t("workbench.desk.pending") : t("workbench.desk.saved"));
  }
  function edit(row: Item, pending = false) {
    epoch++;
    const title=node("input","","mw-input"),content=node("textarea","","mw-input");
    title.value=row.title;
    title.placeholder=t("workbench.desk.title");
    title.setAttribute("aria-label",title.placeholder);
    content.value=row.content ?? "";
    content.rows=7;
    content.placeholder=t("workbench.desk.content");
    content.setAttribute("aria-label",content.placeholder);
    const changed=()=>title.value!==row.title || content.value!==(row.content??"");
    const retry=button(t("workbench.desk.retry"),()=>{
      if(changed())return;
      return write(row,Boolean(row.trashed));
    });
    title.oninput=content.oninput=()=>{dirty=changed();retry.disabled=dirty;};
    const back=button(t("common.control.back"),async()=>{
      if (dirty && await openPageDialog({title:t("common.control.back"),body:t("workbench.desk.discard"),confirmLabel:t("workbench.desk.discard-action")},{signal})!==true) return;
      dirty=false;
      await load();
    });
    const controls=actions(back);
    if (!state.readOnly) {
      if (pending) controls.append(retry);
      else if (row.revision) controls.append(button(row.trashed?t("workbench.desk.restore"):t("workbench.desk.trash"),
        ()=>write({...row,title:title.value,content:content.value},!row.trashed)));
      if (!row.trashed) controls.append(button(pending?t("workbench.desk.save-copy"):t("workbench.desk.save"),()=>{
        if (!title.value.trim() || !content.value.trim()) { notice.textContent=t("workbench.desk.invalid");return; }
        return write({item:pending?crypto.randomUUID():row.item,title:title.value,content:content.value,revision:pending?0:row.revision,kind:pending?"document":row.kind,
          ...(pending && row.operationId ? {replaces:{item:row.item,operationId:row.operationId}} : {})});
      },true));
    }
    if (state.readOnly || row.trashed) title.readOnly=content.readOnly=true;
    main.replaceChildren(title,content);
    if (!state.readOnly && !row.revision && !pending) {
      notice.textContent="";
      main.append(muted(t("workbench.desk.destination",{name:name||teamId})));
      const visibility=teamSaveNotice(state);
      if (visibility) main.append(muted(visibility));
    }
    main.append(controls);
    if (pending) notice.textContent=t("workbench.desk.pending");
    title.focus();
  }
  function attachment(row: Item, own: boolean) {
    const {type,bytes} = JSON.parse(row.content ?? "");
    if(!types.includes(type) || typeof bytes!=="string") throw new Error("Invalid file");
    const data=Uint8Array.from(atob(bytes),s=>s.charCodeAt(0));
    if(type.startsWith("image/")){
      const preview=node("img");
      preview.alt=row.title;
      preview.src="data:"+type+";base64,"+bytes;
      main.append(preview);
    }else main.append(node("pre",new TextDecoder().decode(data),"desk-body"));
    if(own) main.append(button(t("workbench.desk.file"),()=>{
      const a=node("a");
      a.download=row.title;
      a.href=URL.createObjectURL(new Blob([data],{type:"application/octet-stream"}));
      a.click();
      setTimeout(()=>URL.revokeObjectURL(a.href),0);
    }));
  }
  function assignments(desk: Desk,row: Item,index: Index) {
    const invitation=index.pending.find(p=>p.desk===desk.id&&p.item===row.item);
    if (!desk.archived || state.readOnly || row.trashed) return;
    if (row.delivery==="accepted") { main.append(muted(t("workbench.desk.assigned")));return; }
    if (invitation) {
      main.append(muted(t("workbench.desk.waiting",{name:invitation.to!})),
        mutation(t("workbench.desk.withdraw"),row.title,{action:"withdraw",offer:invitation.id}));
      return;
    }
    const ref={desk:desk.id,item:row.item,revision:row.revision};
    const options=node("details");
    options.append(node("summary",t("workbench.desk.offer")));
    for (const person of index.recipients) {
      options.append(mutation(t("workbench.desk.send",{name:person.name}),row.title,
        {...ref,action:"offer",recipient:person.userId,recipientMember:person.membershipId}));
    }
    main.append(mutation(t("workbench.desk.claim"),row.title,{...ref,action:"claim"}));
    if(index.recipients.length) main.append(options);
  }
  async function showList(desk?:Desk,index?:Index) {
    // Opening another desk navigates. Our own list is part of the same load as the local drafts.
    const turn=desk?++epoch:epoch;
    const params:Record<string,string>=desk?{desk:desk.id}:{};
    const list=node("div");
    const filter=node("input","","mw-input");
    filter.type="search";filter.placeholder=t("workbench.desk.filter");
    filter.setAttribute("aria-label",filter.placeholder);
    const items:HTMLElement[]=[];
    const received=node("div");
    const find=()=>{for (const el of items) el.hidden=!el.textContent?.toLocaleLowerCase().includes(filter.value.toLocaleLowerCase());};
    filter.oninput=find;
    const back=button(t("common.control.back"),load);
    const show=async(row:Item)=>{
      const page=await get<{rows:Item[];offline?:boolean}>("read",{...params,item:row.item});
      if(!current(turn))return;
      notice.textContent=page.offline?t("workbench.desk.offline"):"";
      const result=page.rows[0]!;
      if(result.kind==="attachment"){
        main.replaceChildren(button(t("common.control.back"),()=>desk?showList(desk,index):load()),node("strong",result.title||t("workbench.desk.untitled")));
        attachment(result,!desk);
        if(desk) assignments(desk,result,index!);
        else if(!state.readOnly) main.append(button(result.trashed?t("workbench.desk.restore"):t("workbench.desk.trash"),()=>write(result,!result.trashed)));
        return;
      }
      if(!desk) {
        if (!row.item.startsWith("native_")) { edit(result);return; }
        main.replaceChildren(button(t("common.control.back"),load),node("strong",result.title||t("workbench.desk.untitled")),node("div",result.content,"desk-body"));
        if (!state.readOnly && !result.trashed) main.append(button(t("workbench.desk.save-copy"),()=>edit({
          item:crypto.randomUUID(),title:result.title,content:result.content,kind:"document",revision:0,
        })));
        return;
      }
      const body=node("div",result.content,"desk-body");
      main.replaceChildren(button(t("common.control.back"),()=>showList(desk,index)),
        node("strong",result.title||t("workbench.desk.untitled")),body);
      assignments(desk,result,index!);
    };
    const more=async(after="")=>{
      const page=await get<{rows:Item[];offline?:boolean}>("list",{...params,after});
      if (!current(turn)) return;
      if(page.offline)notice.textContent=t("workbench.desk.offline");
      const rows=page.rows.slice(0,100);
      for(const row of rows){
        const group=node("div","","desk-entry");
        const open=button(row.title||t("workbench.desk.untitled"),()=>show(row));
        const meta=[row.trashed?t("workbench.desk.trashed"):row.source?t("workbench.desk.from",{name:row.source}):"",
          row.updated?when(row.updated):""].filter(Boolean).join(" · ");
        group.append(open,muted(meta));
        if (row.source) {
          if(!received.childNodes.length) {received.append(node("strong",t("workbench.desk.received")));list.prepend(received);}
          received.append(group);
        } else list.append(group);
        items.push(group);
      }
      if (page.rows.length>100) {
        const next=button(t("workbench.desk.more"),async()=>{await more(rows[99]!.item);next.remove();});
        list.append(next);
      } else if(!items.length) list.append(muted(t("workbench.desk.empty")));
      find();
    };
    if (desk) main.replaceChildren(back,node("strong",desk.name));
    main.append(filter,list);
    await more();
  }
  async function history() {
    const turn=++epoch;
    main.replaceChildren(button(t("common.control.back"),load));
    const page=async(after="")=>{
      const result=await get<{rows:{id:number;created:number;action:string;name:string;title?:string}[]}>("history",{after});
      if (!current(turn)) return;
      if (!result.rows.length) main.append(muted(t("workbench.desk.empty")));
      for(const r of result.rows.slice(0,50)) main.append(node("p",[when(r.created),r.name,r.action==="read"&&r.title?
        t("workbench.desk.read",{title:r.title}):t("workbench.desk.list")].join(" · ")));
      if(result.rows.length>50){
        const more=button(t("workbench.desk.more"),async()=>{await page(String(result.rows[49]!.id));more.remove();});
        main.append(more);
      }
    };
    await page();
  }
  function management(index:Index) {
    for (const n of index.notices) {
      const event = n.action==="custody"?t("workbench.desk.custody",{name:n.name}):n.action==="archive"?t("workbench.desk.notice",{name:n.name}):n.action==="decline"?t("workbench.desk.declined"):
        n.action==="withdraw"?t("workbench.desk.withdrawn"):t("workbench.desk.assigned");
      main.append(muted([when(n.created),n.action==="archive"||n.action==="custody"?"":n.name,event].filter(Boolean).join(" · ")));
    }
    if (index.owner) {
      for (const archived of [false,true]) {
        const desks=index.desks.filter(d=>Boolean(d.archived)===archived);
        main.append(node("strong",t(archived?"workbench.desk.archive":"workbench.desk.active")));
        if (!desks.length) main.append(muted(t("workbench.desk.empty")));
        for (const desk of desks) {
          const review=button(t("workbench.desk.inspect"),async()=>{
            const title=t("workbench.desk.inspect");
            if (await openPageDialog({title,body:t("workbench.desk.inspect-confirm",{name:desk.name}),confirmLabel:title},{signal})===true && panel.open) await showList(desk,index);
          });
          main.append(actions(node("span",desk.name),muted(globalThis.format.number(desk.total)+" · "+when(desk.updated)),review));
        }
      }
    } else {
      if(!index.pending.length&&!index.notices.length)main.append(muted(t("workbench.desk.empty")));
      for (const offer of index.pending) {
        const message=t("workbench.desk.invite",{name:offer.name});
        main.append(node("p",message));
        if(!state.readOnly) main.append(actions(mutation(t("workbench.desk.accept"),message,{action:"accept",offer:offer.id}),
          mutation(t("workbench.desk.decline"),message,{action:"decline",offer:offer.id})));
      }
    }
  }
  async function load(receipt = "") {
    const turn=++epoch;
    notice.textContent=t("workbench.desk.working");
    main.replaceChildren();
    try {
      if(manage){
        const result=await get<Index>("index");
        if (!current(turn) || result.member!==state.membershipId) return;
        notice.textContent="";
        management(result);
      } else {
        const local=await get<{rows:Item[]}>("pending");
        if(!current(turn))return;
        notice.textContent="";
        const bar=actions();
        if (!state.readOnly) bar.append(button(t("workbench.desk.new"),()=>edit({item:crypto.randomUUID(),title:"",revision:0,kind:"document"})));
        bar.append(button(t("workbench.desk.history"),history));
        main.append(bar);
        if(local.rows.length){
          main.append(muted(t("workbench.desk.pending-title")));
          for(const row of local.rows)main.append(button(row.title,()=>{
            if(row.kind!=="attachment")return edit(row,true);
            epoch++;
            main.replaceChildren(button(t("common.control.back"),load));
            attachment(row,true);
            if(!state.readOnly){
              const discard=row.operationId?mutation(t("common.control.delete"),row.title,{action:"discard",item:row.item,operationId:row.operationId}):null;
              main.append(actions(button(t("workbench.desk.retry"),()=>write(row,Boolean(row.trashed))),...(discard?[discard]:[])));
            }
          }));
        }
        await showList();
      }
    } catch(error) {
      if(!current(turn))return;
      failure(error);main.append(button(t("common.control.retry"),load));
    }
    if(receipt && current(turn))notice.textContent=[receipt,notice.textContent].filter(Boolean).join(" · ");
  }
  let events: ReturnType<typeof subscribeShellEvents> | undefined;
  const stopEvents = () => { events?.close(); events = undefined; };
  const verify = async () => {
    if (!panel.open || signal.aborted) return;
    try {
      const view = await molisWorkRequest<{status?:TeamSpaceStatus}>("/api/spaces?view=teams", {signal});
      const now = view.status;
      if (!now || now.teamId!==teamId || now.role!==state.role || now.membershipId!==state.membershipId || now.workbenchEpoch!==state.workbenchEpoch || now.readOnly!==state.readOnly) hide();
    } catch { hide(); }
  };
  function hide(){
    if(dirty&&!manage)return;
    stopEvents();
    epoch++;
    main.replaceChildren();
    notice.textContent="";
    panel.open=false;
  }
  panel.ontoggle=()=>{
    if(!panel.open){hide();return;}
    if(manage && !events) events=subscribeShellEvents({ frame(event) { if ((event.kind === "platform" && event.topic === "sync") || event.kind === "reset") void verify(); } });
    if(!dirty)void load();
  };
  signal.addEventListener("abort",()=>{dirty=false;hide();},{once:true});
  if (manage) {
    window.addEventListener("offline",hide,{signal});
    document.addEventListener("visibilitychange",()=>{if(document.hidden)hide();},{signal});
  }
  return panel;
}

export function teamWorkbenchManagement(teamId:string,status:TeamSpaceStatus,signal:AbortSignal) {
  return workbench(teamId,status,signal,true);
}

export function bindMyWorkbench(root:HTMLElement) {
  const target=root.querySelector<HTMLElement>("[data-my-workbench]");
  const kind=document.body.dataset.workbenchSpace;
  if(!target || kind!=="team")return ()=>{};
  const controller=new AbortController(),signal=controller.signal;
  const t=globalThis.t.text.bind(globalThis.t);
  target.replaceChildren();
  const mount=async()=>{
    try {
      const {id,status,name}=await teamDestination(signal);
      if(signal.aborted)return;
      target.replaceChildren(workbench(id,status,signal,false,name));
    } catch(error) {
      if(signal.aborted)return;
      const why=node("p","","mw-muted");
      why.setAttribute("role","alert");
      molisWorkRequest.show(why,error,t("workbench.desk.failed"));
      const retry=node("button",t("common.control.retry"),"mw-btn mw-btn--secondary");
      retry.type="button";retry.onclick=()=>{retry.disabled=true;void mount();};
      target.replaceChildren(why,retry);
    }
  };
  void mount();
  return ()=>controller.abort();
}
