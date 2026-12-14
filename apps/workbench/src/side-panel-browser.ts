import { escapeHtml, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SidePanelPrimitives } from "./side-panel.js";

/**
 * The browser tab of the side panel (specs/archive/side-panel P2). The page lives in the local Host's browser; this tab shows
 * its screencast and sends the person's pointer, keys and input-method text back over one socket. The address bar,
 * problems, dialogs, file choosing and downloads are all this tab's; what the assistant does on the page shows here too.
 */
export function renderSideBrowser({ icon }: SidePanelPrimitives): string {
  const tool = (action: string, label: string, glyph: Parameters<SidePanelPrimitives["icon"]>[0], extra = "") =>
    `<button class="side-browser-tool" type="button" data-browser-action="${action}" aria-label="${label}" title="${label}"${extra}>${icon(glyph)}</button>`;
  return `<div class="side-browser" data-browser>
      <form class="side-browser-bar" data-browser-bar role="toolbar" aria-label="${uiText("workbench.side-panel-browser.browser-address-navigation")}">
        ${tool("back", uiText.text("workbench.side-panel-browser.back"), "back", " disabled")}${tool("forward", uiText.text("workbench.side-panel-browser.forward"), "arrow", " disabled")}${tool("reload", uiText.text("workbench.side-panel-browser.refresh"), "refresh")}${tool("stop", uiText.text("workbench.side-panel-browser.stop-loading"), "x", " hidden")}
        <label class="side-browser-address" data-browser-address-field>
          <span class="side-browser-identity" data-browser-identity aria-hidden="true">${icon("globe")}</span>
          <span class="side-browser-lock" data-browser-lock hidden aria-hidden="true">${icon("lock")}</span>
          <input type="text" inputmode="url" data-browser-address placeholder="${uiText("workbench.side-panel-browser.enter-address-search")}" aria-label="${uiText("workbench.side-panel-browser.address")}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="go">
        </label>
        ${tool("sites", uiText.text("workbench.side-panel-browser.what-assistant-may-do-sites"), "shield", ' aria-haspopup="true" aria-expanded="false"')}${tool("give", uiText.text("workbench.side-panel-browser.hand-page-assistant"), "sparkles")}
      </form>
      <div class="side-browser-search" data-search-picker hidden role="group" aria-labelledby="browser-search-prompt">
        <strong id="browser-search-prompt">${uiText("workbench.side-panel-browser.choose-engine")}</strong>
        <div class="side-browser-actions-row" data-search-choices></div>
      </div>
      <div class="side-browser-sites" data-browser-sites hidden role="dialog" aria-label="${uiText("workbench.side-panel-browser.what-assistant-may-do-sites")}"></div>
      <div class="side-browser-approval" data-browser-approval hidden role="alertdialog" aria-live="assertive" aria-label="${uiText("workbench.side-panel-browser.assistant-asks-confirm")}"></div>
      <div class="side-browser-strip" data-browser-strip hidden></div>
      <div class="side-browser-view" data-browser-view role="application" aria-roledescription="${uiText("workbench.side-panel-browser.web-page")}" aria-label="${uiText("workbench.side-panel-browser.web-page")}">
        <canvas data-browser-canvas aria-hidden="true"></canvas>
        <textarea class="side-browser-keys-textarea" data-browser-keys aria-label="${uiText("workbench.side-panel-browser.type-into-page")}" autocomplete="off" autocapitalize="off" spellcheck="false" tabindex="-1"></textarea>
        <span class="side-browser-marker" data-browser-marker hidden aria-hidden="true"></span>
        <div class="side-browser-cover" data-browser-cover>
          <div class="side-browser-cover-copy" data-browser-cover-copy>
            <p class="side-browser-cover-title">${uiText("workbench.side-panel-browser.enter-address-above-start-browsing")}</p>
            <p>${uiText("workbench.side-panel-browser.sign-ins-here-separate-own-browser-site-sign")}</p>
          </div>
        </div>
        <div class="side-browser-sheet" data-browser-sheet hidden role="dialog" aria-modal="false" aria-labelledby="side-browser-sheet-title"></div>
      </div>
      <div class="side-browser-control" data-browser-control hidden role="status" aria-live="polite"></div>
      <input type="file" data-browser-file hidden tabindex="-1">
    </div>`;
}

export const SIDE_BROWSER_STYLES = String.raw`
.side-browser{position:relative;display:flex;flex-direction:column;flex:1;min-height:0}
.side-browser-search{padding:8px;border-bottom:1px solid var(--line)}
.side-browser-search[hidden]{display:none}
.side-browser-bar{display:flex;align-items:center;gap:2px;flex:none;padding:6px 8px;border-bottom:1px solid var(--line)}
.side-browser-tool{display:inline-grid;place-items:center;flex:none;width:30px;height:30px;border:0;border-radius:8px;background:transparent;color:var(--muted);cursor:pointer;transition:background-color var(--dur-hover) var(--ease-quint),color var(--dur-hover) var(--ease-quint)}
.side-browser-tool svg{width:16px;height:16px}
.side-browser-tool:hover:not(:disabled){background:var(--nav-hover);color:var(--ink)}
.side-browser-tool:disabled{opacity:.4;cursor:default}
.side-browser-tool[hidden]{display:none}
.side-browser-tool:focus-visible,.side-browser-address:focus-within{outline:2px solid var(--focus,var(--accent));outline-offset:-2px}
.side-browser-address{display:flex;align-items:center;gap:6px;flex:1;min-width:0;height:32px;margin:0 4px;padding:0 10px;border-radius:8px;background:var(--wash,var(--nav-hover));color:var(--ink)}
.side-browser-address svg{width:14px;height:14px;flex:none;color:var(--muted)}
.side-browser-address [hidden]{display:none}
.side-browser-address input{flex:1;min-width:0;border:0;padding:0;background:transparent;color:inherit;font:inherit;font-size:13px;outline:none}
.side-browser-address input::placeholder{color:var(--faint,var(--muted))}
.side-browser-strip{display:flex;align-items:center;gap:8px;flex:none;padding:8px 12px;border-bottom:1px solid var(--line);font-size:12px;color:var(--ink-soft,var(--ink))}
.side-browser-strip[hidden]{display:none}
.side-browser-strip p{flex:1;min-width:0;margin:0;line-height:1.5}
.side-browser-strip[data-tone=problem]{background:color-mix(in srgb,var(--red,#b03d45) 8%,var(--paper))}
.side-browser-view{position:relative;flex:1;min-height:0;overflow:hidden;background:var(--paper);outline:none;cursor:default}
.side-browser-view:focus-within{box-shadow:inset 0 0 0 2px color-mix(in srgb,var(--accent) 40%,transparent)}
.side-browser-view canvas{position:absolute;inset:0;display:block;width:100%;height:100%}
.side-browser-keys-textarea{position:absolute;left:0;top:0;width:1px;height:1px;padding:0;border:0;opacity:0;resize:none;overflow:hidden;font-size:16px;pointer-events:none}
.side-browser-marker{position:absolute;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;border:2px solid var(--accent);background:color-mix(in srgb,var(--accent) 18%,transparent);pointer-events:none;transition:transform var(--dur-move) var(--ease-quint),opacity var(--dur-move) var(--ease-quint)}
.side-browser-marker[hidden]{display:none}
.side-browser-cover{position:absolute;inset:0;display:grid;place-items:center;padding:24px;background:var(--paper);color:var(--muted);font-size:13px;line-height:1.7;text-align:center}
.side-browser-cover[hidden]{display:none}
.side-browser-cover-copy{max-width:340px}
.side-browser-cover-copy p{margin:0 0 8px}
.side-browser-cover-title{color:var(--ink);font-size:15px;font-weight:500}
.side-browser-cover .mw-btn{margin-top:8px}
.side-browser-sheet{position:absolute;left:12px;right:12px;top:12px;display:grid;gap:10px;padding:16px;border:1px solid var(--line);border-radius:12px;background:var(--paper);box-shadow:var(--lift-3);font-size:13px;line-height:1.6}
.side-browser-sheet[hidden]{display:none}
.side-browser-sheet h2{margin:0;font-size:13px;font-weight:600}
.side-browser-sheet p{margin:0;overflow-wrap:anywhere;white-space:pre-wrap;max-height:40vh;overflow:auto}
.side-browser-sheet input[type=text]{height:32px;padding:0 10px;border:1px solid var(--line);border-radius:8px;background:var(--paper);color:var(--ink);font:inherit;font-size:13px}
.side-browser-sheet .side-browser-actions{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end}
.side-browser-control{display:flex;align-items:center;gap:8px;flex:none;padding:8px 12px;border-top:1px solid var(--line);font-size:12px}
.side-browser-control[hidden]{display:none}
.side-browser-control p{flex:1;min-width:0;margin:0;line-height:1.5}
.side-browser-control[data-mode=assistant]{background:color-mix(in srgb,var(--accent) 8%,var(--paper))}
.side-browser-approval,.side-browser-sites{display:grid;gap:8px;flex:none;padding:12px;border-bottom:1px solid var(--line);font-size:13px;line-height:1.6}
.side-browser-approval{background:color-mix(in srgb,var(--accent) 7%,var(--paper))}
.side-browser-approval[hidden],.side-browser-sites[hidden]{display:none}
.side-browser-approval-note{margin:0;color:var(--muted)}
.side-browser-approval h2,.side-browser-sites h2{margin:0;font-size:13px;font-weight:600}
.side-browser-approval p,.side-browser-sites p{margin:0;overflow-wrap:anywhere}
.side-browser-approval-copy{display:contents}
.side-browser-approval dl{display:grid;grid-template-columns:auto minmax(0,1fr);gap:2px 12px;margin:0;font-size:12px}
.side-browser-approval dt{color:var(--muted)}.side-browser-approval dd{margin:0;overflow-wrap:anywhere}
.side-browser-actions-row{display:flex;flex-wrap:wrap;gap:8px}
.side-browser-sites ul{display:grid;gap:4px;margin:0;padding:0;list-style:none}
.side-browser-sites li{display:flex;align-items:center;gap:8px;font-size:12px}
.side-browser-toggle{display:flex;align-items:center;gap:8px;font-size:12px}
.side-browser-sites li span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media(min-width:601px) and (max-width:760px){
  @container side-panel (max-width:420px){
    .side-browser-approval{gap:6px;padding-block:8px}
    .side-browser-approval .side-browser-actions-row{flex-wrap:nowrap;gap:6px}
    .side-browser-approval .mw-btn{flex:1 1 0;min-width:0;padding-inline:6px;white-space:normal;overflow-wrap:anywhere;line-height:1.2;text-align:center}
    .side-browser-approval [data-browser-action=approve-site]{flex-grow:1.6}
    .side-browser-approval-copy{display:block;max-height:clamp(26px,calc(33dvh - 159px),120px);overflow:auto}
    .side-browser-approval-copy:focus-visible{outline:var(--focus-stroke);outline-offset:var(--focus-stroke-inset,-1px)}
    .side-browser-approval-copy dl{margin-block-start:4px}
    .side-browser:has(.side-browser-sites:not([hidden])){display:grid;grid-template:min-content min-content min-content minmax(0,1fr) min-content/minmax(0,1fr)}
    .side-browser>*{grid-column:1}
    .side-browser-bar{grid-row:1}
    .side-browser-approval{grid-row:2}
    .side-browser-strip{grid-row:3}
    .side-browser-view,.side-browser-sites{grid-row:4}
    .side-browser-control{grid-row:5}
    .side-browser-sites{z-index:1;align-self:start;min-height:0;max-height:100%;grid-template-columns:minmax(0,1fr);overflow:auto;background:var(--paper)}
    .side-browser-sites ul{grid-template-columns:minmax(0,1fr)}
    @media(max-height:750px){
      .side-browser-bar,.side-browser-control{padding-block:4px}
      .side-browser-control p{line-height:1.35;max-height:3lh;overflow:auto;overflow-wrap:anywhere}
      .side-browser-control .mw-btn{flex:none;max-width:52%;white-space:normal;line-height:1.25;text-align:center}
    }
  }
}
@media(prefers-reduced-motion:reduce){.side-browser-marker{transition:none}}
`;

/** Runs once per workbench document; connects the first time the browser tab shows. */
// Shipped without its full-line comments (they stay in this source).
export const SIDE_BROWSER_SCRIPT = String.raw`(() => {
  if(document.body.hasAttribute('data-pane-embedded'))return;
  const root=document.querySelector('[data-browser]'),projectId=document.body.dataset.projectId;
  if(!root||!projectId)return;
  const readText=globalThis.t.text;
  const $=(selector)=>root.querySelector(selector);
  const view=$('[data-browser-view]'),canvas=$('[data-browser-canvas]'),keys=$('[data-browser-keys]'),address=$('[data-browser-address]');
  const cover=$('[data-browser-cover]'),coverCopy=$('[data-browser-cover-copy]'),strip=$('[data-browser-strip]'),sheet=$('[data-browser-sheet]');
  const control=$('[data-browser-control]'),marker=$('[data-browser-marker]'),fileInput=$('[data-browser-file]');
  const esc=${escapeHtml};
  const ctx=canvas.getContext('2d');
  let socket=null,ready=false,state=null,shown=false,panelOpen=false,retry=0,retryTimer=null,pending=null,drawing=false,selection='',copyId=0,awaitingCopy=null,announced='',announcedUrgent=false,alertHeld=false,queuedAddress=null,attached=false,lastMode='person',lastWork=null,reviewRead=0,reviewing=null,reviewMode=null,reviewRow=null;
  const routePrefix=document.body.dataset.routePrefix||('/projects/'+encodeURIComponent(projectId));
  const approval=$('[data-browser-approval]'),sitesBox=$('[data-browser-sites]');
  const deciding=new Set();
  let fileChoice=null,sitesRender=0;
  const invalidateCopy=()=>{
    selection='';copyId++;
    awaitingCopy?.reject();awaitingCopy=null;
  };
  const readSelection=()=>{invalidateCopy();sendRaw({type:'copy',request_id:copyId});};
  const sendRaw=(message)=>{if(socket&&socket.readyState===1&&ready)socket.send(JSON.stringify(message));};
  const picker=$('[data-search-picker]');
  let submittedAddress=null;
  const navigate=(input,engine)=>{
    picker.hidden=true;
    submittedAddress=input;
    if(ready)sendRaw({type:'navigate',input,search_engine:engine});
    else queuedAddress={input,engine};
  };
  const viewport=()=>{const rect=view.getBoundingClientRect();return {width:Math.max(240,Math.floor(rect.width)),height:Math.max(200,Math.floor(rect.height)),dpr:Math.min(2,Math.max(1,devicePixelRatio||1))};};
  const visible=()=>shown&&panelOpen&&document.visibilityState==='visible';
  const connect=()=>{
    if(socket)return;
    clearTimeout(retryTimer);
    socket=new WebSocket((location.protocol==='https:'?'wss:':'ws:')+'//'+location.host+'/browser');
    socket.binaryType='arraybuffer';
    socket.addEventListener('open',()=>{socket.send(JSON.stringify({type:'auth',token:molisWorkRequest.token()}));});
    socket.addEventListener('message',event=>{
      if(event.data instanceof ArrayBuffer){pending=event.data;if(!drawing)draw();return;}
      let message;try{message=JSON.parse(event.data);}catch{return;}
      if(message.type==='ready'){ready=true;retry=0;attached=false;if(shown)attach();else sendRaw({type:'watch',project_id:projectId});return;}
      if(message.type==='state'){state=message.state;render();follow();return;}
      if(message.type==='choose-search-engine'&&message.input===submittedAddress){
        $('[data-search-choices]').innerHTML=message.engines.map(engine=>browserButton('choose-engine',engine.name,'secondary',engine.id)).join('')
          +browserButton('cancel-search',readText("common.control.cancel"),'ghost');
        address.value=message.input;picker.hidden=false;picker.querySelector('button')?.focus();return;
      }
      if(message.type==='copied'){
        if(message.request_id===copyId){
          selection=message.text||'';
          if(selection)awaitingCopy?.resolve(selection);else awaitingCopy?.reject();
          awaitingCopy=null;
        }
        return;
      }
      if(message.type==='error'){invalidateCopy();say(message.message,true);}
    });
    socket.addEventListener('close',()=>{invalidateCopy();socket=null;ready=false;attached=false;retryTimer=setTimeout(connect,Math.min(15000,500*2**retry++));});
  };
  // Listening starts with the workbench; the browser itself starts only when the tab is first shown.
  const attach=()=>{if(attached||!ready)return;attached=true;sendRaw({type:'attach',project_id:projectId,viewport:viewport()});sendRaw({type:'visible',visible:visible()});if(queuedAddress){navigate(queuedAddress.input,queuedAddress.engine);queuedAddress=null;}};
  const draw=async()=>{
    drawing=true;
    while(pending){
      const bytes=pending;pending=null;
      try{
        const bitmap=await createImageBitmap(new Blob([bytes],{type:'image/jpeg'}));
        if(canvas.width!==bitmap.width||canvas.height!==bitmap.height){canvas.width=bitmap.width;canvas.height=bitmap.height;}
        ctx.drawImage(bitmap,0,0);bitmap.close?.();
      }catch{/* Skip undecodable browser stream frame and await next frame. */}
    }
    drawing=false;
  };
  // An alert stays until the next alert or the person's own next click or key: a polite line that comes meanwhile
  // (the page finishing, the Assistant's step) is dropped, not queued; the next render says it again if still true.
  // Said by the page's one announcer (U-S), an alert in its urgent region; the panel keeps no region of its own.
  const say=(text,urgent)=>{urgent=!!urgent;if(!text||(alertHeld&&!urgent)||(text===announced&&urgent===announcedUrgent))return;announced=text;announcedUrgent=urgent;alertHeld=urgent;window.molisAnnounce?.(text,{urgent});};
  // Capture phase, so the click that triggers a refusal frees the old alert before the new one is said. These live
  // as long as root, like the panel's other listeners: the script runs once per document and root is never replaced.
  root.addEventListener('pointerdown',()=>{alertHeld=false;},true);
  root.addEventListener('keydown',event=>{if(!['Shift','Control','Alt','Meta'].includes(event.key))alertHeld=false;},true);
  const tool=(name)=>$('[data-browser-action="'+name+'"]');
  const browserButton=(action,label,kind='secondary',scope)=>'<button class="mw-btn mw-btn--'+kind+' mw-btn--sm" type="button" data-browser-action="'+action+'"'+(scope===undefined?'':' data-scope="'+esc(scope)+'"')+'>'+esc(label)+'</button>';
  const problemText=(fault)=>{
    if(!fault)return '';
    switch(fault.code){
      case 'browser.not_found':return globalThis.t.text("workbench.side-panel-browser.problem-not-found");
      case 'browser.profile_in_use':return globalThis.t.text("workbench.side-panel-browser.problem-profile-in-use");
      case 'browser.crashed':return globalThis.t.text("workbench.side-panel-browser.problem-crashed");
      case 'browser.page_crashed':return globalThis.t.text("workbench.side-panel-browser.problem-page-crashed");
      case 'browser.blocked_scheme':return globalThis.t.text("workbench.side-panel-browser.problem-blocked-scheme",{scheme:fault.scheme||''});
      case 'browser.start_failed':
        if(fault.detail==='closed')return globalThis.t.text("workbench.side-panel-browser.problem-start-closed");
        if(fault.detail==='timeout')return globalThis.t.text("workbench.side-panel-browser.problem-start-timeout");
        if(fault.detail==='launch_error'&&fault.engine)return globalThis.t.text("workbench.side-panel-browser.problem-start-engine-failed",{engine:fault.engine});
        if(fault.detail==='exited'&&fault.engine)return globalThis.t.text("workbench.side-panel-browser.problem-start-engine-exited",{engine:fault.engine});
        return globalThis.t.text("workbench.side-panel-browser.problem-start-failed");
      case 'browser.load_failed':
        switch(fault.detail){
          case 'forbidden_origin':return globalThis.t.text("workbench.side-panel-browser.problem-load-forbidden-origin");
          case 'name_not_resolved':return globalThis.t.text("workbench.side-panel-browser.problem-load-name-not-resolved");
          case 'network_disconnected':return globalThis.t.text("workbench.side-panel-browser.problem-load-network-disconnected");
          case 'connection_refused':return globalThis.t.text("workbench.side-panel-browser.problem-load-connection-refused");
          case 'timed_out':return globalThis.t.text("workbench.side-panel-browser.problem-load-timed-out");
          case 'cert_error':return globalThis.t.text("workbench.side-panel-browser.problem-load-cert-error");
          case 'blocked_by_client':return globalThis.t.text("workbench.side-panel-browser.problem-load-blocked-by-client");
          case 'aborted':return globalThis.t.text("workbench.side-panel-browser.problem-load-aborted");
          case 'other':if(fault.error_text)return globalThis.t.text("workbench.side-panel-browser.problem-load-other",{detail:fault.error_text});
          default:return globalThis.t.text("workbench.side-panel-browser.problem-load-unreachable");
        }
      default:return globalThis.t.text("workbench.side-panel-browser.problem-load-unreachable");
    }
  };
  const render=()=>{
    if(!state)return;
    tool('back').disabled=!state.can_go_back;tool('forward').disabled=!state.can_go_forward;
    tool('reload').hidden=state.loading;tool('stop').hidden=!state.loading;
    tool('give').disabled=!state.url;
    if(document.activeElement!==address&&picker.hidden)address.value=state.url||'';
    $('[data-browser-lock]').hidden=!state.secure;$('[data-browser-identity]').hidden=state.secure;
    $('[data-browser-address-field]').title=state.origin?(state.secure?globalThis.t.text("workbench.side-panel-browser.secure-connection")+' · ':globalThis.t.text("workbench.side-panel-browser.connection-not-encrypted")+' · ')+state.origin:'';
    view.setAttribute('aria-label',state.title||state.origin?globalThis.t.text("workbench.side-panel-browser.named-page",{title:state.title||state.origin}):globalThis.t.text("workbench.side-panel-browser.web-page"));
    // What covers the page: a problem that leaves nothing to show, or the start page.
    const fault=state.problem;
    const faultText=problemText(fault);
    const blank=!state.url&&!state.loading;
    if(fault&&(state.status==='unavailable'||state.status==='stopped'||state.status==='crashed')){
      cover.hidden=false;
      const action=fault.code==='browser.not_found'?browserButton('retry',globalThis.t.text("common.control.retry")):fault.code==='browser.page_crashed'?browserButton('reload',globalThis.t.text("workbench.side-panel-browser.reload")):browserButton('restart',globalThis.t.text("workbench.side-panel-browser.restart-browser"));
      coverCopy.innerHTML='<p class="side-browser-cover-title">'+esc(fault.code==='browser.not_found'?globalThis.t.text("workbench.side-panel-browser.no-browser-available"):fault.code==='browser.page_crashed'?globalThis.t.text("workbench.side-panel-browser.page-crashed"):globalThis.t.text("workbench.side-panel-browser.browser-not-running"))+'</p><p>'+esc(faultText)+'</p>'+action;
      say(faultText,true);
    }else if(state.status==='starting'){
      cover.hidden=false;coverCopy.innerHTML='<p class="side-browser-cover-title">'+esc(globalThis.t.text("workbench.side-panel-browser.starting-browser"))+'</p>';
    }else if(blank){
      cover.hidden=false;
      coverCopy.innerHTML='<p class="side-browser-cover-title">'+esc(globalThis.t.text("workbench.side-panel-browser.enter-address-above-start-browsing"))+'</p><p>'+esc(globalThis.t.text("workbench.side-panel-browser.sign-ins-here-separate-own-browser-site-sign"))+(state.engine?'</p><p>'+esc(globalThis.t.text("workbench.side-panel-browser.using-name-computer",{name:state.engine})):'')+'</p>';
    }else cover.hidden=true;
    // The strip above the page: a page problem the page still shows behind, or the window a page opened.
    if(fault&&cover.hidden){strip.hidden=false;strip.dataset.tone='problem';strip.innerHTML='<p>'+esc(faultText)+'</p>'+(fault.code==='browser.load_failed'?browserButton('reload',globalThis.t.text("workbench.side-panel-browser.refresh")):'');say(faultText,true);}
    else if(state.popup_depth>0){strip.hidden=false;strip.dataset.tone='popup';strip.innerHTML='<p>'+esc(globalThis.t.text("workbench.side-panel-browser.window-page-opened-example-sign-closing-returns-original"))+'</p>'+browserButton('popup-close',globalThis.t.text("workbench.side-panel-browser.close-return"));}
    else{strip.hidden=true;strip.innerHTML='';}
    renderSheet();renderControl();
    // A page that failed to load is announced by its problem above, never as opened.
    if(state.status==='ready'&&!state.loading&&state.title&&!fault)say(globalThis.t.text("workbench.side-panel-browser.opened-title",{title:state.title}));
  };
  const renderSheet=()=>{
    const dialog=state.dialog,chooser=state.file_chooser,download=[...state.downloads].reverse().find(item=>item.state==='completed'&&!seenDownloads.has(item.id));
    if(dialog){
      const title={alert:globalThis.t.text("workbench.side-panel-browser.message-page"),confirm:globalThis.t.text("workbench.side-panel-browser.page-asks-confirm"),prompt:globalThis.t.text("workbench.side-panel-browser.page-asks-input"),beforeunload:globalThis.t.text("workbench.side-panel-browser.leave-page")}[dialog.type]||globalThis.t.text("workbench.side-panel-browser.message-page");
      sheet.innerHTML='<h2 id="side-browser-sheet-title">'+esc(title)+' · '+esc(state.origin)+'</h2><p>'+esc(dialog.message)+'</p>'+(dialog.type==='prompt'?'<input type="text" data-browser-prompt value="'+esc(dialog.default_prompt)+'" aria-label="'+esc(globalThis.t.text("workbench.side-panel-browser.input"))+'">':'')+'<div class="side-browser-actions">'+(dialog.type==='alert'?'':browserButton('dialog-cancel',globalThis.t.text("common.control.cancel")))+browserButton('dialog-accept',dialog.type==='beforeunload'?globalThis.t.text("workbench.side-panel-browser.leave"):globalThis.t.text("common.control.confirm"),'primary')+'</div>';
      sheet.dataset.kind='dialog';sheet.dataset.id=dialog.id;sheet.hidden=false;
    }else if(chooser){
      sheet.innerHTML='<h2 id="side-browser-sheet-title">'+esc(globalThis.t.text("workbench.side-panel-browser.page-asks-file"))+'</h2><p>'+esc(globalThis.t.text("workbench.side-panel-browser.files-choose-will-be-sent-origin",{origin:state.origin||globalThis.t.text("workbench.side-panel-browser.page")}))+'</p><div class="side-browser-actions">'+browserButton('file-cancel',globalThis.t.text("common.control.cancel"))+browserButton('file-pick',chooser.multiple?globalThis.t.text("workbench.side-panel-browser.choose-files"):globalThis.t.text("workbench.side-panel-browser.choose-file"),'primary')+'</div>';
      sheet.dataset.kind='file';sheet.dataset.id=chooser.id;sheet.hidden=false;fileInput.multiple=!!chooser.multiple;
    }else if(download){
      sheet.innerHTML='<h2 id="side-browser-sheet-title">'+esc(globalThis.t.text("workbench.side-panel-browser.download-finished"))+'</h2><p>'+esc(download.filename)+'</p><div class="side-browser-actions">'+browserButton('download-dismiss',globalThis.t.text("common.control.close"))+'<a class="mw-btn mw-btn--primary mw-btn--sm" data-browser-download="'+esc(download.id)+'" href="/projects/'+encodeURIComponent(projectId)+'/api/browser/downloads/'+encodeURIComponent(download.id)+'" download="'+esc(download.filename)+'">'+esc(globalThis.t.text("workbench.side-panel-browser.save-computer"))+'</a></div>';
      sheet.dataset.kind='download';sheet.dataset.id=download.id;sheet.hidden=false;
    }else{sheet.hidden=true;sheet.innerHTML='';delete sheet.dataset.kind;}
  };
  const seenDownloads=new Set();
  const renderControl=()=>{
    const mode=state.control?.mode||'person',activity=state.control?.activity;
    if(mode==='assistant'){
      control.hidden=false;control.dataset.mode=mode;
      control.innerHTML='<p><strong>'+esc(globalThis.t.text("workbench.side-panel-browser.assistant-working-here"))+'</strong> · '+esc(activity?.summary||state.origin)+'</p>'+browserButton('takeover',globalThis.t.text("workbench.side-panel-browser.take-over"));
      if(activity?.point){const scaleX=view.clientWidth/(state.viewport.width||1),scaleY=view.clientHeight/(state.viewport.height||1);marker.style.left=activity.point.x*scaleX+'px';marker.style.top=activity.point.y*scaleY+'px';marker.hidden=false;}else marker.hidden=true;
      say(activity?.summary||globalThis.t.text("workbench.side-panel-browser.assistant-working-here"));
    }else if(mode==='taken-over'){
      control.hidden=false;control.dataset.mode=mode;marker.hidden=true;
      control.innerHTML='<p>'+esc(globalThis.t.text("workbench.side-panel-browser.have-taken-over-assistant-paused"))+'</p>'+browserButton('handback',globalThis.t.text("workbench.side-panel-browser.hand-back-assistant"),'primary');
    }else{control.hidden=true;control.innerHTML='';marker.hidden=true;}
  };
  // When the Assistant starts using this project's page, the panel opens on it (once per piece of work), without focus.
  const follow=()=>{
    const mode=state.control?.mode||'person',work=state.control?.work_id||null;
    if(mode==='assistant'&&(lastMode!=='assistant'||work!==lastWork)&&!visible())document.dispatchEvent(new CustomEvent('molis:side-open',{detail:{tab:'browser'}}));
    const changed=mode!==lastMode||work!==lastWork;
    lastMode=mode;lastWork=work;
    // A step may already be waiting (the panel was reloaded, or the person took the page over): look once per change.
    if(changed&&reviewRow)renderApproval(reviewRow);
    if(changed||!reviewRead)void readReviews();
  };
  const isSiteField=(field)=>Boolean(field&&field.key==='site');
  const isWarningField=(field)=>Boolean(field&&field.key==='warning');
  // The waiter can disappear without settling the review or changing browser control. Recheck only
  // while offering a choice. Schedule from the last answer so a slow read is never overtaken by a tick.
  let reviewTimer,readingReviews=false;
  const watchReview=()=>{
    clearTimeout(reviewTimer);
    if(!readingReviews&&visible()&&reviewRow&&(reviewRow.decisions.approve.available||reviewRow.decisions.reject.available))
      reviewTimer=setTimeout(()=>readReviews(true),2000);
  };
  const readReviews=async(visibleOnly=false)=>{
    const read=++reviewRead;
    clearTimeout(reviewTimer);readingReviews=true;
    let rows;
    try{
      const result=await molisWorkRequest(routePrefix+'/api/agent/reviews?status=pending');
      rows=(result.reviews||[]).filter(row=>row.request?.document?.tool==='surface-act'&&(row.request.document.fields||[]).some(isSiteField)&&(!row.receipt||row.receipt.status==='pending'));
    }catch{/* Keep the visible card when a read fails. */}
    if(read!==reviewRead)return;
    readingReviews=false;
    if(rows&&(!visibleOnly||visible()))renderApproval(rows[0]||null);
    watchReview();
  };
  const focusBrowserTab=()=>{
    const tab=document.querySelector('[data-side-tab=browser][aria-selected=true]');
    const target=tab?.getClientRects().length?tab:document.querySelector('[data-side-ear=browser]');
    if(visible()&&target?.getClientRects().length)target.focus({preventScroll:true});
  };
  const paintApprovalBusy=()=>{
    const busy=deciding.has(reviewing)?'true':null;
    for(const choice of approval.querySelectorAll('[data-browser-action]'))choice.ariaDisabled=busy;
  };
  document.addEventListener('molis-work:attention',()=>void readReviews());
  const renderApproval=(row)=>{
    reviewRow=row;
    const focused=approval.contains(document.activeElement)?document.activeElement:null;
    if(!row){if(focused)focusBrowserTab();approval.hidden=true;approval.innerHTML='';reviewing=null;reviewMode=null;return;}
    const held=state?.control?.mode==='taken-over';
    const mode=JSON.stringify([held,row.decisions,row.request.reference.version]);
    const same=reviewing===row.request.review_id;
    if(same&&reviewMode===mode)return;
    if(!same&&focused)focusBrowserTab();
    const scroll=same&&(!held||focused)?approval.querySelector('.side-browser-approval-copy').scrollTop:0;
    reviewing=row.request.review_id;reviewMode=mode;approval.dataset.reviewVersion=row.request.reference.version;
    const doc=row.request.document||{},fields=doc.fields||[],site=(fields.find(isSiteField)||{}).value||state?.origin||'';
    // Uploads always ask; a blank page is no site to remember.
    const upload=fields.some(isWarningField),remember=!upload&&/^https?:\/\//.test(site);
    // While the person holds the page the step cannot run; after the handback the Assistant looks again first.
    const note=held?'<p class="side-browser-approval-note">'+esc(globalThis.t.text("workbench.side-panel-browser.while-hold-page-step-wont-run-after-hand"))+'</p>':!row.decisions.approve.available?'<p class="side-browser-approval-note">'+esc(globalThis.say.text(row.decisions.approve.reason))+'</p>':'';
    const details=fields.filter(field=>!isSiteField(field)).map(field=>'<dt>'+esc(field.label)+'</dt><dd>'+esc(field.value)+'</dd>').join('');
    const choices=held||!row.decisions.approve.available?'':(remember?browserButton('approve-site',globalThis.t.text("workbench.side-panel-browser.dont-ask-again-site"),'primary')+browserButton('approve-once',globalThis.t.text("workbench.side-panel-browser.allow-once"),'secondary'):browserButton('approve-once',globalThis.t.text("workbench.side-panel-browser.allow-once"),'primary'));
    approval.innerHTML='<h2 id="side-browser-approval-title" tabindex="-1">'+esc(globalThis.t.text("workbench.side-panel-browser.assistant-asks-confirm"))+'</h2>'
      +'<div class="side-browser-approval-copy" role="group" aria-labelledby="side-browser-approval-title" tabindex="0">'
      +note+'<p>'+esc(doc.summary||globalThis.t.text("workbench.side-panel-browser.assistant-wants-act-page"))+'</p><dl>'+details+'</dl></div>'
      +'<div class="side-browser-actions-row">'+choices+(row.decisions.reject.available?browserButton('reject',globalThis.t.text("workbench.side-panel-browser.dont-allow"),'ghost'):'')+'</div>';
    approval.dataset.site=site;approval.hidden=false;
    paintApprovalBusy();
    const copy=approval.querySelector('.side-browser-approval-copy');
    copy.scrollTop=scroll;
    if(same&&focused){
      const next=focused.dataset.browserAction?tool(focused.dataset.browserAction):copy;
      const fallback=copy.getClientRects().length?copy:approval.querySelector('h2');
      (next?.getClientRects().length?next:fallback).focus({preventScroll:true});
    }
    if(!visible())document.dispatchEvent(new CustomEvent('molis:side-open',{detail:{tab:'browser'}}));
    say(globalThis.t.text("workbench.side-panel-browser.assistant-asks-confirm-what",{what:doc.summary||''}),true);
  };
  const decide=async(decision,id,site)=>{
    if(!id||deciding.has(id))return;
    const version=approval.dataset.reviewVersion;
    deciding.add(id);paintApprovalBusy();
    try{
      // W2-18-BROWSER-GRANT-01: the site is saved first; a refused save throws here, so the step is not approved.
      if(site)await setSite(site,'allow');
      const body={review_id:id,version,decision};
      if(decision==='approve'&&!site)body.lifespan='once';
      await molisWorkRequest(routePrefix+'/api/agent/reviews/decide',{body,fallback:globalThis.t.text("workbench.side-panel-browser.answer-was-not-sent")});
      if(reviewing===id)renderApproval(null);
      void readReviews();
    }catch(error){fail(error);}
    finally{deciding.delete(id);if(reviewing===id)paintApprovalBusy();}
  };
  const sitesUrl='/api/browser/sites';
  const renderSites=async()=>{
    const here=state?.origin||'',request=++sitesRender;
    let rows,enabled;
    try{rows=(await molisWorkRequest(sitesUrl)).sites||[];enabled=(await molisWorkRequest('/api/browser/assistant')).enabled!==false;}
    catch(error){
      if(request!==sitesRender||sitesBox.hidden)return;
      sitesBox.innerHTML='<h2>'+esc(globalThis.t.text("workbench.side-panel-browser.what-assistant-may-do-sites"))+'</h2><p class="side-browser-sites-error" role="alert"></p><div class="side-browser-actions-row">'+browserButton('sites-retry',globalThis.t.text("common.control.retry"))+'</div>';
      molisWorkRequest.show(sitesBox.querySelector('.side-browser-sites-error'),error);
      return;
    }
    if(request!==sitesRender||sitesBox.hidden)return;
    const mine=rows.find(row=>row.scope===here);
    const label=(row)=>row.decision==='allow'?globalThis.t.text("workbench.side-panel-browser.may-act-without-asking"):globalThis.t.text("workbench.side-panel-browser.blocked-looking-acting");
    sitesBox.innerHTML='<h2>'+esc(globalThis.t.text("workbench.side-panel-browser.what-assistant-may-do-sites"))+'</h2>'+(here?'<p>'+esc(here)+' · '+esc(mine?label(mine):globalThis.t.text("workbench.side-panel-browser.asks-before-every-action"))+'</p><div class="side-browser-actions-row">'+(mine?.decision!=='allow'?browserButton('site-allow',globalThis.t.text("workbench.side-panel-browser.may-act-without-asking"),'secondary',here):'')+(mine?.decision!=='block'?browserButton('site-block',globalThis.t.text("workbench.side-panel-browser.block-assistant-site"),'secondary',here):'')+(mine?browserButton('site-forget',globalThis.t.text("workbench.side-panel-browser.ask-every-time-again"),'ghost',here):'')+'</div>':'<p>'+esc(globalThis.t.text("workbench.side-panel-browser.open-site-set-here"))+'</p>')
      +(rows.filter(row=>row.scope!==here).length?'<ul>'+rows.filter(row=>row.scope!==here).map(row=>'<li><span>'+esc(row.scope)+' · '+esc(label(row))+'</span><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-browser-action="site-forget" data-scope="'+esc(row.scope)+'">'+esc(globalThis.t.text("workbench.side-panel-browser.undo"))+'</button></li>').join('')+'</ul>':'')
      +'<p class="side-browser-cover-copy">'+esc(globalThis.t.text("workbench.side-panel-browser.uploading-file-always-asks-first"))+'</p>'
      +'<label class="side-browser-toggle"><input type="checkbox" data-browser-assistant'+(enabled?' checked':'')+'> '+esc(globalThis.t.text("workbench.side-panel-browser.let-assistant-use-side-panel-browser"))+'</label>';
  };
  const setSite=(scope,decision)=>molisWorkRequest(sitesUrl,{body:{scope,decision},fallback:globalThis.t.text("workbench.side-panel-browser.not-saved")});
  const post=(path,body)=>molisWorkRequest('/projects/'+encodeURIComponent(projectId)+'/api/browser/'+path,{body:body||{},fallback:globalThis.t.text("workbench.side-panel-browser.that-did-not-finish")});
  const fail=(error)=>say(molisWorkRequest.text(error),true);
  root.addEventListener('submit',event=>{event.preventDefault();navigate(address.value);address.blur();focusPage();});
  address.addEventListener('input',()=>{picker.hidden=true;submittedAddress=null;});
  address.addEventListener('focus',()=>address.select());
  address.addEventListener('keydown',event=>{if(event.key==='Escape'&&state){address.value=state.url||'';event.stopPropagation();event.preventDefault();focusPage();}});
  root.addEventListener('click',async event=>{
    // Checked by node type, not instanceof: a node first touched from a same-origin frame carries that frame's prototype.
    const target=event.target?.nodeType===1?event.target.closest('[data-browser-action],[data-browser-download]'):null;if(!target)return;
    if(target.matches('[data-browser-download]')){seenDownloads.add(target.dataset.browserDownload);setTimeout(()=>{if(state)renderSheet();},0);return;}
    const action=target.dataset.browserAction;
    if(action==='choose-engine'&&submittedAddress!==null){navigate(submittedAddress,target.dataset.scope);focusPage();return;}
    if(action==='cancel-search'){picker.hidden=true;submittedAddress=null;address.focus();return;}
    if(action==='back'||action==='forward'){sendRaw({type:'history',delta:action==='back'?-1:1});return;}
    if(action==='reload'){sendRaw({type:'reload'});return;}
    if(action==='stop'){sendRaw({type:'stop'});return;}
    if(action==='retry'||action==='restart'){sendRaw({type:'restart'});return;}
    if(action==='popup-close'){sendRaw({type:'popup-close'});return;}
    if(action==='dialog-accept'||action==='dialog-cancel'){sendRaw({type:'dialog',id:sheet.dataset.id,accept:action==='dialog-accept',prompt_text:sheet.querySelector('[data-browser-prompt]')?.value});focusPage();return;}
    if(action==='file-cancel'){sendRaw({type:'file-chooser-cancel',id:sheet.dataset.id});focusPage();return;}
    if(action==='file-pick'){
      if(!state?.file_chooser||state.file_chooser.id!==sheet.dataset.id)return;
      fileChoice={id:state.file_chooser.id,origin:state.origin,url:state.url};fileInput.value='';fileInput.click();return;
    }
    if(action==='download-dismiss'){seenDownloads.add(sheet.dataset.id);renderSheet();return;}
    if(action==='give'){
      // What the person sees (their selection, or the page's readable text), with where and when it came from; the
      // Assistant offers it above the bar and the person decides what to ask.
      try{
        const capture=(await post('capture',{})).capture;
        const at=globalThis.t.text("common.generated.formatted", { value: { kind: "date", at: capture.captured_at, style: "datetime-with-seconds" } });
        const title=(capture.selection?globalThis.t.text("workbench.side-panel-browser.selection-page"):globalThis.t.text("workbench.side-panel-browser.web-page-2"))+' · '+(capture.title||capture.origin);
        const head=globalThis.t.text("workbench.side-panel-browser.source-url",{url:capture.url})+'\n'+globalThis.t.text("workbench.side-panel-browser.taken-side-panel-browser",{at});
        const text=head+'\n\n'+capture.text;
        window.dispatchEvent(new CustomEvent('molis:assistant-message',{detail:{message_id:crypto.randomUUID(),purpose:'suggest',source:{surface:'browser',title:globalThis.t.text("workbench.side-panel-browser.side-panel-browser")},
          text:'',materials:[{title,text,url:capture.url}]}}));
        say(globalThis.t.text("workbench.side-panel-browser.handed-page-assistant-confirm-above-bar-put-input"));
      }catch(error){fail(error);}
      return;
    }
    if(action==='takeover'||action==='handback'){sendRaw({type:action});document.dispatchEvent(new CustomEvent('molis:side-browser-control',{detail:{action,project_id:projectId,session_id:state?.control?.work_id||null}}));if(action==='handback')say(globalThis.t.text("workbench.side-panel-browser.handed-back-assistant-looks-page-again-before-going"));return;}
    if(action==='approve-once'||action==='reject'||action==='approve-site'){
      await decide(action==='reject'?'reject':'approve',reviewing,action==='approve-site'?approval.dataset.site:undefined);return;
    }
    if(action==='sites'){const open=sitesBox.hidden;sitesBox.hidden=!open;target.setAttribute('aria-expanded',String(open));if(open)await renderSites();else sitesRender++;return;}
    if(action==='sites-retry'){await renderSites();return;}
    if(action==='site-allow'||action==='site-block'||action==='site-forget'){try{await setSite(target.dataset.scope,action.slice(5));await renderSites();}catch(error){fail(error);}return;}
  });
  sitesBox.addEventListener('change',async event=>{
    if(event.target?.nodeType!==1||!event.target.matches('input[data-browser-assistant]'))return;
    const enabled=event.target.checked;
    try{await molisWorkRequest('/api/browser/assistant',{body:{enabled}});}catch{event.target.checked=!enabled;say(globalThis.t.text("workbench.side-panel-browser.not-saved"),true);return;}
    say(enabled?globalThis.t.text("workbench.side-panel-browser.assistant-may-use-side-panel-browser-still-asks"):globalThis.t.text("workbench.side-panel-browser.assistant-no-longer-uses-side-panel-browser"));
  });
  fileInput.addEventListener('change',async()=>{
    const files=[...fileInput.files||[]],choice=fileChoice;fileChoice=null;if(!files.length||!choice)return;
    try{
      const encoded=await Promise.all(files.map(file=>new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve({name:file.name,data:String(reader.result).split(',')[1]||''});reader.onerror=()=>reject(reader.error);reader.readAsDataURL(file);})));
      if(choice.id!==state?.file_chooser?.id||choice.origin!==state.origin||choice.url!==state.url)throw new Error(globalThis.t.text("workbench.side-panel-browser.files-were-not-given-page"));
      await post('upload',{chooser_id:choice.id,files:encoded});
      say(globalThis.t.text("workbench.side-panel-browser.gave-count-file-s-page",{count:files.length}));
    }catch(error){fail(error);}
    focusPage();
  });
  // Pointer and wheel, in the page's CSS pixels.
  const point=(event)=>{const rect=canvas.getBoundingClientRect(),w=state?.viewport.width||rect.width,h=state?.viewport.height||rect.height;return {x:Math.round((event.clientX-rect.left)*w/rect.width),y:Math.round((event.clientY-rect.top)*h/rect.height)};};
  const modifiers=(event)=>(event.altKey?1:0)|(event.ctrlKey?2:0)|(event.metaKey?4:0)|(event.shiftKey?8:0);
  const buttonName=(value)=>value===0?'left':value===1?'middle':value===2?'right':'none';
  let moveFrame=0,lastMove=null,down=false;
  canvas.addEventListener('pointerdown',event=>{
    if(!state||!cover.hidden)return;
    invalidateCopy();event.preventDefault();canvas.setPointerCapture(event.pointerId);down=true;focusPage(event);
    sendRaw({type:'mouse',event:'down',...point(event),button:buttonName(event.button),buttons:event.buttons,click_count:Math.max(1,event.detail||1),modifiers:modifiers(event)});
  });
  canvas.addEventListener('pointermove',event=>{
    if(!state||!cover.hidden)return;
    lastMove=event;if(moveFrame)return;
    moveFrame=requestAnimationFrame(()=>{moveFrame=0;const e=lastMove;if(!e)return;sendRaw({type:'mouse',event:'move',...point(e),button:down?buttonName(0):'none',buttons:e.buttons,click_count:0,modifiers:modifiers(e)});});
  });
  const release=(event)=>{if(!down)return;down=false;sendRaw({type:'mouse',event:'up',...point(event),button:buttonName(event.button),buttons:event.buttons,click_count:Math.max(1,event.detail||1),modifiers:modifiers(event)});readSelection();};
  canvas.addEventListener('pointerup',release);canvas.addEventListener('pointercancel',release);
  canvas.addEventListener('contextmenu',event=>event.preventDefault());
  view.addEventListener('wheel',event=>{if(!state||!cover.hidden)return;event.preventDefault();const scale=event.deltaMode===1?16:event.deltaMode===2?view.clientHeight:1;sendRaw({type:'mouse',event:'wheel',...point(event),button:'none',buttons:0,click_count:0,modifiers:modifiers(event),delta_x:event.deltaX*scale,delta_y:event.deltaY*scale});},{passive:false});
  // Keys and input methods go through a hidden field that stays focused while the person types into the page.
  const focusPage=(event)=>{if(event){const rect=view.getBoundingClientRect();keys.style.left=Math.max(0,event.clientX-rect.left)+'px';keys.style.top=Math.max(0,event.clientY-rect.top)+'px';}keys.focus({preventScroll:true});};
  const forwardKey=(event,type)=>{
    const text=type==='down'&&event.key.length===1?event.key:type==='down'&&event.key==='Enter'?'\r':undefined;
    sendRaw({type:'key',event:type,key:event.key,code:event.code,key_code:event.keyCode||0,text,modifiers:modifiers(event)});
  };
  let composing=false;
  keys.addEventListener('keydown',event=>{
    if(composing||event.isComposing||event.keyCode===229)return;
    // Shift+Escape hands the keyboard back to the panel; plain Escape belongs to the page, like every other key.
    if(event.key==='Escape'&&event.shiftKey){event.preventDefault();event.stopPropagation();$('[data-browser-action="reload"]')?.focus();return;}
    const mod=event.metaKey||event.ctrlKey;
    if(mod&&(event.key==='v'||event.key==='V'))return; // the paste event below carries the text
    if(mod&&['c','x'].includes(event.key.toLowerCase()))return;
    if(!['Meta','Control','Shift','Alt'].includes(event.key))invalidateCopy();
    event.preventDefault();event.stopPropagation();forwardKey(event,'down');
    if(mod&&event.key.toLowerCase()==='a')readSelection();
  });
  keys.addEventListener('keyup',event=>{if(composing||event.isComposing)return;event.preventDefault();forwardKey(event,'up');if(event.shiftKey||event.key.startsWith('Arrow'))readSelection();});
  keys.addEventListener('compositionstart',()=>{composing=true;});
  keys.addEventListener('compositionupdate',event=>sendRaw({type:'compose',text:event.data||''}));
  keys.addEventListener('compositionend',event=>{composing=false;sendRaw({type:'compose',text:''});if(event.data)sendRaw({type:'text',text:event.data});keys.value='';});
  keys.addEventListener('input',event=>{if(composing||event.isComposing)return;if(keys.value){sendRaw({type:'text',text:keys.value});keys.value='';}});
  keys.addEventListener('paste',event=>{event.preventDefault();const text=event.clipboardData?.getData('text/plain');if(text)sendRaw({type:'text',text});});
  const copyFromPage=async(event)=>{
    event.preventDefault();
    if(!ready||socket?.readyState!==1)return;
    invalidateCopy();
    const id=copyId;
    try{
      const reply=new Promise((resolve,reject)=>{
        awaitingCopy={resolve,reject};
        sendRaw({type:'copy',request_id:id});
      });
      if(globalThis.ClipboardItem&&navigator.clipboard?.write){
        await navigator.clipboard.write([new ClipboardItem({'text/plain':reply.then(text=>new Blob([text],{type:'text/plain'}))})]);
      }else await navigator.clipboard.writeText(await reply);
      if(event.type==='cut'&&id===copyId&&selection&&document.activeElement===keys){
        const key={type:'key',key:'x',code:'KeyX',key_code:88,modifiers:/Mac/.test(navigator.platform)?4:2};
        sendRaw({...key,event:'down'});sendRaw({...key,event:'up'});invalidateCopy();
      }
    }catch{if(id===copyId)say(readText('workbench.plugin-frame.copy-failed'),true);}
    finally{if(id===copyId)awaitingCopy=null;}
  };
  keys.addEventListener('copy',copyFromPage);
  keys.addEventListener('cut',copyFromPage);
  // Size and visibility follow the panel.
  let resizeTimer=null;
  new ResizeObserver(()=>{clearTimeout(resizeTimer);resizeTimer=setTimeout(()=>{if(ready&&view.clientWidth)sendRaw({type:'resize',viewport:viewport()});if(state)renderControl();},120);}).observe(view);
  const syncVisible=()=>{sendRaw({type:'visible',visible:visible()});watchReview();};
  document.addEventListener('visibilitychange',syncVisible);
  connect();
  document.addEventListener('molis:side-shown',event=>{
    panelOpen=event.detail?.open!==false;
    const now=event.detail?.tab==='browser'&&panelOpen;
    if(now&&!shown){shown=true;connect();attach();}else shown=now&&shown;
    if(now&&event.detail?.target?.url){navigate(event.detail.target.url);}
    syncVisible();
  });
})();`.replace(/^[ \t]*\/\/.*\n/gm, "");
