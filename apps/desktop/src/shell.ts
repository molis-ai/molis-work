import { PLATFORM_RECEIVE_STATION } from "@molis-ai/molis-work-contracts/platform/ui";

/**
 * The page half of the desktop shell. The app marks its own window once, before any page script runs (the Tauri
 * `initialization_script` sets `molisWorkNativeDesktop`); addresses carry no desktop flag. In that window the page takes
 * the native layout (`html[data-native-desktop]`) and, with the Tauri bridge present, the native account, links and shelf.
 */
export const NATIVE_DESKTOP_BOOTSTRAP_SCRIPT = `(()=>{
  if(globalThis.molisWorkNativeDesktop!==true)return;
  const root=document.documentElement;
  root.dataset.nativeDesktop="true";
  root.style.setProperty("--desktop-window-safe-inline-start","88px");
  if(!globalThis.__TAURI__)return;
  globalThis.molisWorkPersonalAccountFetch=async(path,options={})=>{
    const method=options.method||"GET";
    const loginNonce=method==="POST"&&path==="/api/personal/login?entry=1"&&options.headers?.["X-Molis-Account-Login"];
    const result=await globalThis.__TAURI__.core.invoke("personal_account_request",{path,method,...(loginNonce?{loginNonce}:{})});
    return new Response(JSON.stringify(result.body),{status:result.status,headers:{"Content-Type":"application/json"}});
  };
  globalThis.molisWorkUiTransport=(input,options)=>{
    const url=new URL(input,location.href);
    if(url.origin!==location.origin||!url.pathname.startsWith('/api/personal/')||url.pathname.endsWith('/native-attach')||url.searchParams.has('browser'))return null;
    return globalThis.molisWorkPersonalAccountFetch(url.pathname+url.search,options);
  };
  globalThis.molisWorkOpenExternalUrl=(url)=>globalThis.__TAURI__.core.invoke("open_external_url",{url});
  // What the system shows of the person's notifications (system_notices.rs): whether it does, its sample, its settings, and the one they pressed there.
  // Each is async: a part of the bridge that is not there is a refusal its caller handles, not an error that stops the page.
  const notices=async name=>globalThis.__TAURI__.core.invoke(name);
  globalThis.molisWorkSystemNotices={state:()=>notices("system_notices"),sample:()=>notices("system_notices_try"),openSettings:()=>notices("system_notices_open_settings"),
    pressed:()=>notices("system_notice_pressed"),onPressed:async listener=>globalThis.__TAURI__.event.listen("molis:notice-pressed",()=>listener())};
  globalThis.molisWorkOpenShelf=()=>globalThis.molisWorkOpenPlugin?.(${JSON.stringify(PLATFORM_RECEIVE_STATION)});
  const relayShelfEvent=(name,detail)=>{
    if(typeof CustomEvent==="function"&&typeof window!=="undefined"&&typeof window.dispatchEvent==="function"){
      const init=detail!==undefined?{detail}:undefined;
      if(name==="molis:shelf-notice")window.dispatchEvent(new CustomEvent("molis:shelf-notice",init));
      else if(name==="molis:shelf-refresh")window.dispatchEvent(new CustomEvent("molis:shelf-refresh",init));
    }
    if(typeof document==="undefined"||typeof document.querySelector!=="function")return;
    const frame=document.querySelector('[data-side-body^="plugin:${PLATFORM_RECEIVE_STATION}/"] > iframe[data-side-frame]');
    frame?.contentWindow?.postMessage({type:"molis:shelf-desktop-event",name,detail:detail??null},location.origin);
  };
  const noticeKeys={
    "original-not-registered":"workbench.desktop-shelf.original-not-registered",
    "batch-partial-failed":"workbench.desktop-shelf.batch-partial-failed",
    "folder-too-large":"workbench.desktop-shelf.folder-too-large",
    "no-items-to-process":"workbench.desktop-shelf.no-items-to-process",
    "action-failed":"workbench.desktop-shelf.action-failed",
    "add-failed":"workbench.desktop-shelf.add-failed",
    "service-unreachable":"workbench.desktop-shelf.service-unreachable",
    "file-read-failed":"workbench.desktop-shelf.file-read-failed",
    "folder-read-failed":"workbench.desktop-shelf.folder-read-failed",
    "invalid-filename":"workbench.desktop-shelf.invalid-filename",
    "busy":"workbench.desktop-shelf.busy",
    "no-browser-hotkey":"workbench.desktop-shelf.no-browser-hotkey",
    "need-browser-automation":"workbench.desktop-shelf.need-browser-automation",
    "browser-no-url":"workbench.desktop-shelf.browser-no-url",
    "browser-not-readable":"workbench.desktop-shelf.browser-not-readable",
    "files-self":"workbench.desktop-shelf.files-self",
    "files-browser":"workbench.desktop-shelf.files-browser",
    "files-need-finder":"workbench.desktop-shelf.files-need-finder",
    "files-empty-finder":"workbench.desktop-shelf.files-empty-finder",
    "files-empty":"workbench.desktop-shelf.files-empty",
  };
  globalThis.molisWorkShelfNotice=(message,partial=false,originalWarning=null,notice=null)=>{
    if(typeof CustomEvent!=="function"||typeof window==="undefined"||typeof window.dispatchEvent!=="function")return;
    message=String(message||"");
    const tr=(code,args)=>{
      if(typeof code!=="string"||!Object.hasOwn(noticeKeys,code)||typeof globalThis.t?.text!=="function")return null;
      const out=globalThis.t.text(noticeKeys[code],args??undefined);
      const miss=globalThis.t.text("common.text.unavailable");
      return out&&out!=="…"&&out!==miss?out:null;
    };
    let display=message;
    if(notice&&typeof notice==="object"){
      const primary=tr(notice.code,notice.args);
      const warn=tr(notice.warning_code);
      if(primary)display=warn?primary+"\\n"+warn:primary;
      else if(warn&&originalWarning&&message.endsWith(originalWarning))display=message.slice(0,-originalWarning.length)+warn;
    }else if(originalWarning&&message.endsWith(originalWarning)){
      const warn=tr("original-not-registered");
      if(warn)display=message.slice(0,-originalWarning.length)+warn;
    }
    relayShelfEvent("molis:shelf-notice",{message:display});
    const toast=document.querySelector("[data-settings-toast], [data-toast]");
    if(!toast||!globalThis.molisWorkRequest?.toast)return;
    globalThis.molisWorkRequest.toast(toast,null,display,{ms:5000});
    if(partial===true){toast.setAttribute("data-mw-state","partial");toast.classList.remove("is-error");}
  };
  const dropTitle=value=>[...value.slice(0,160)].slice(0,80).join("");
  globalThis.molisWorkShelfRefresh=(detail)=>{
    if(detail?.from){
      // Dropped from another app: it arrives from where it was let go, or from the window's edge nearest to that.
      const {from,...landed}=detail,width=160,height=34,hold=(value,most)=>Math.max(0,Math.min(value,most));
      detail=landed;
      document.dispatchEvent(new CustomEvent("molis-work:transfer-animate",{detail:{to:{kind:"shelf"},count:landed.item_ids.length,
        from:{layout:"chip",title:dropTitle(from.title),rect:{x:hold(from.x-width/2,innerWidth-width),y:hold(from.y-height/2,innerHeight-height),width,height}}}}));
    }
    relayShelfEvent("molis:shelf-refresh",detail);
  };
  // 「说给助理」 on the edge wheel: a drop goes into the message box, and nothing is sent. Words go as they are. A file is read
  // back from the Shelf, where the shell put it; a copy made only for this leaves the Shelf once the message box has it.
  // Whatever does not get there stays on the Shelf, and the person is told why.
  globalThis.molisWorkTellAssistant=async({text,item_ids=[],transit=false})=>{
    const request=globalThis.molisWorkRequest,shelf="/api/platform/shelf",item=id=>shelf+"/items/"+encodeURIComponent(id);
    const word=(key,args)=>globalThis.t.text(key,args);
    // The Assistant cancels the event when it has taken what came with it; a page without one takes nothing.
    const given=detail=>!document.dispatchEvent(new CustomEvent("molis:assistant-open",{cancelable:true,detail}));
    let reason,cleanupFailed=false;
    try{
      if(text){
        if(given({ask:true,materials:[{title:dropTitle(text.split("\\n",1)[0]),text}]}))return;
        // The intended destination was a message draft, so a URL must not fetch a page on this detour.
        await request(shelf+"/items",{method:"POST",body:{text,capture:false}});
        reason=word("workbench.desktop-shelf.no-message-box");
      }else{
        const {materials,results}=await request(shelf+"/"),files=[],read=[];
        for(const id of item_ids){
          const entry=[...materials,...results].find(one=>one.item_id===id);
          // C-03: what the Shelf keeps from AI does not reach it by way of the message box either.
          if(!entry||entry.sensitive){reason=word(entry?"workbench.shelf.error.sensitive-processing":"workbench.desktop-shelf.action-failed");continue;}
          const response=await request(item(id)+"/file",{as:"response"});
          if(!response.ok){
            const refused=await response.json().catch(()=>null);
            reason=typeof refused?.error==="string"&&refused.error||word("workbench.desktop-shelf.file-read-failed");
            continue;
          }
          const name=/filename\\*=UTF-8''([^;]+)/iu.exec(response.headers.get("content-disposition")||"")?.[1];
          const blob=await response.blob();
          // The Host sends what it does not show in a page as plain bytes; without a type the message box goes by the name. What the Shelf knows to be text is said to be.
          files.push(new File([blob],name?decodeURIComponent(name):entry.name,{type:blob.type==="application/octet-stream"?(entry.words?"text/plain":""):blob.type}));
          read.push(id);
        }
        if(files.length&&!given({ask:true,files}))reason=word("workbench.desktop-shelf.no-message-box");
        else if(transit){
          const removed=await Promise.allSettled(read.map(id=>request(item(id)+"/delete",{method:"POST",body:{}})));
          cleanupFailed=removed.some(answer=>answer.status==="rejected");
        }
      }
    }catch(error){
      if(text){
        request.toast(document.querySelector("[data-settings-toast], [data-toast]"),null,word("workbench.desktop-shelf.add-failed"),{ms:8000});
        return;
      }
      reason=request.text(error);
    }
    globalThis.molisWorkShelfRefresh?.({item_ids:[]});
    const message=[reason&&word("workbench.desktop-shelf.left-on-shelf",{reason}),cleanupFailed&&word("workbench.desktop-shelf.transit-not-removed")].filter(Boolean).join("\\n");
    if(message)request.toast(document.querySelector("[data-settings-toast], [data-toast]"),null,message,{ms:8000});
  };
  let lastHostReconnect=0;
  globalThis.molisWorkHostReconnected=()=>{
    const now=Date.now();
    if(now-lastHostReconnect<250)return;
    lastHostReconnect=now;
    if(typeof CustomEvent==="function"&&typeof document!=="undefined"&&typeof document.dispatchEvent==="function"){
      document.dispatchEvent(new CustomEvent("molis-work:attention-refresh",{detail:{reconnected:true}}));
    }
    void globalThis.molisWorkRefreshShelfPreferences?.();
    globalThis.molisWorkShelfRefresh?.();
  };
  globalThis.__TAURI__?.event?.listen?.("molis:host-reconnected",()=>{globalThis.molisWorkHostReconnected?.();})?.catch?.(()=>{});
  const shelfPanel=()=>{
    const box=document.querySelector('[data-side-block^="plugin:${PLATFORM_RECEIVE_STATION}/"]:not([hidden],[data-folded])')?.getBoundingClientRect();
    return box&&box.width>0&&box.height>0?{x:box.left,y:box.top,width:box.width,height:box.height}:null;
  };
  let notifying=0;
  const notifyShelfSurface=()=>{
    if(notifying)return;
    notifying=requestAnimationFrame(()=>{
      notifying=0;
      try{
        globalThis.__TAURI__?.core?.invoke("shelf_surface_changed",{panel:shelfPanel(),language:root.lang,theme:root.dataset.resolvedTheme,skin:root.dataset.uiSkin}).catch(()=>{});
      }catch{/* Ignore transient Tauri bridge invoke failure while notifying shelf geometry. */}
    });
  };
  const watchShelfSurface=()=>{
    if(!document.body||window.top!==window)return;
    new MutationObserver(notifyShelfSurface).observe(document.body,{attributes:true,attributeFilter:["data-side-open"]});
    new MutationObserver(notifyShelfSurface).observe(document.documentElement,{attributes:true,attributeFilter:["lang","data-resolved-theme","data-ui-skin"]});
    const panel=document.getElementById("side-panel");
    if(panel){
      new MutationObserver(notifyShelfSurface).observe(panel,{subtree:true,childList:true,attributes:true,attributeFilter:["hidden","data-folded"]});
      new ResizeObserver(notifyShelfSurface).observe(panel);
      panel.addEventListener("transitionend",notifyShelfSurface);
    }
    addEventListener("resize",notifyShelfSurface);
    notifyShelfSurface();
  };
  if(document.body)watchShelfSurface();
  else if(typeof document.addEventListener==="function")document.addEventListener("DOMContentLoaded",watchShelfSurface);
  const nativeWindow=globalThis.__TAURI__?.window?.getCurrentWindow();
  if(nativeWindow?.label==="main" && window.top===window){
    const setNativeFocus=(focused)=>{
      if(typeof focused!=="boolean")return;
      globalThis.molisWorkNativeWindowFocused=focused;
      if(typeof globalThis.molisWorkWindowFocusChanged==="function"){
        globalThis.molisWorkWindowFocusChanged(focused);
      }else{
        root.dataset.windowActive=String(document.visibilityState!=="hidden"&&focused);
      }
    };
    if(globalThis.__TAURI__?.event?.listen){
      globalThis.molisWorkNativeFocusBridged=true;
      globalThis.__TAURI__.event.listen("molis:window-focus",(event)=>{
        const payload=event?.payload;
        setNativeFocus(typeof payload==="boolean"?payload:payload?.focused);
      })?.catch?.(()=>{});
    }
    nativeWindow.isFocused?.()?.then?.((focused)=>{
      if(typeof globalThis.molisWorkNativeWindowFocused!=="boolean")setNativeFocus(Boolean(focused));
    })?.catch?.(()=>{});
    const startShelfPreferences=()=>{
      const invoke=settings=>globalThis.__TAURI__.core.invoke("shelf_sync_device_preferences",{settings});
      if(document.body.hasAttribute("data-account-entry")){void invoke(null).catch(()=>{});return;}
      let stream, current, running, stopped=false, applying=Promise.resolve();
      const stop=()=>{stream?.close();stream=undefined;current?.abort();};
      // A native update already in flight cannot be aborted. Apply newer values after it, or clear them on exit.
      const apply=(settings,signal)=>{
        const next=applying.then(async()=>{
          if(signal.aborted)return false;
          await invoke(settings);
          return !signal.aborted;
        });
        applying=next.catch(()=>false);
        return next;
      };
      const read=async()=>{
        if(stopped||globalThis.molisWorkAccountTransition?.preparing)return false;
        current?.abort();
        const controller=current=new AbortController(),signal=controller.signal;
        try{
          const {values}=await globalThis.molisWorkRequest("/api/platform/shelf/preferences/read",{method:"POST",body:{keys:["shelf.hotkeys","shelf.drop_wheel"]},signal});
          const hotkeys=values.find(item=>item.key==="shelf.hotkeys"&&item.state==="ok");
          const wheel=values.find(item=>item.key==="shelf.drop_wheel"&&item.state==="ok");
          if(signal.aborted||!hotkeys||typeof wheel?.value!=="boolean")return false;
          return await apply({hotkeys:hotkeys.value,drop_wheel_enabled:wheel.value},signal);
        }catch(error){
          if(!signal.aborted&&[401,403,404,503].includes(error?.status))await apply(null,signal).catch(()=>{});
          return false;
        }
      };
      const refresh=()=>running=read();
      const watch=()=>{
        if(stopped||stream)return;
        stream=globalThis.molisWorkSubscribeShellEvents?.({frame(frame){
          if(frame.kind==="reset"||frame.partition_id===null&&(frame.kind==="directory"||
            frame.kind==="invalidate"&&frame.plugin_uuid===${JSON.stringify(PLATFORM_RECEIVE_STATION)}&&frame.topics.includes("self")))void refresh();
        }});
        void refresh();
      };
      globalThis.molisWorkRefreshShelfPreferences=async()=>{
        // The same write can also trigger an invalidation. Report what the newest refresh actually applied.
        let requested=refresh();
        while(!await requested){
          if(stopped||requested===running)return false;
          requested=running;
        }
        return true;
      };
      addEventListener("pagehide",()=>{stopped=true;stop();},{once:true});
      globalThis.molisWorkAccountTransition?.page(document.body,async()=>{stop();},async()=>{stopped=true;stop();await running;await applying;await invoke(null);},watch);
      watch();
    };
    if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",startShelfPreferences,{once:true});else startShelfPreferences();
  }
  if(nativeWindow){
    // The buttons stay the same size in screen points while WebKit scales CSS pixels.
    let pageZoom=1, measuredHeight, observedBar, barObserver;
    const syncWindowInset=()=>root.style.setProperty("--desktop-window-safe-inline-start",
      root.dataset.nativeFullscreen==="true"?"2px":88/pageZoom+"px");
    // WebKit keeps zoom across navigations. Use the last value from this window
    // for the first paint, before the native page-finished callback runs.
    const zoomKey="molis-work:window-zoom";
    try{
      const saved=Number(sessionStorage.getItem(zoomKey));
      if(saved>=0.5&&saved<=3){pageZoom=saved;syncWindowInset();}
    }catch{ /* The native callback still supplies the zoom if storage is unavailable. */ }
    globalThis.molisWorkMeasureTitlebar=(zoom=pageZoom)=>{
      if(zoom!==pageZoom){
        pageZoom=zoom;
        syncWindowInset();
        try{sessionStorage.setItem(zoomKey,String(zoom));}catch{ /* Only the next page needs it. */ }
      }
      const bar=document.querySelector("header[data-tauri-drag-region]");
      if(!bar)return null;
      measuredHeight=bar.getBoundingClientRect().height;
      // WebKit may cross a CSS breakpoint after set_zoom returns, without a native resize.
      if(nativeWindow.label==="main"&&observedBar!==bar){
        barObserver?.disconnect();
        observedBar=bar;
        barObserver=new ResizeObserver(()=>{
          if(bar.getBoundingClientRect().height!==measuredHeight){
            nativeWindow.emitTo("main","molis:titlebar-resized").catch((error)=>{
              console.warn("Molis Work could not notify the window of a new titlebar height",error);
            });
          }
        });
        barObserver.observe(bar);
      }
      return [measuredHeight,pageZoom];
    };
    const syncFullscreen=async()=>{
      try{
        const fullscreen=await nativeWindow.isFullscreen();
        root.dataset.nativeFullscreen=String(fullscreen);
        syncWindowInset();
      }catch(error){console.warn("Molis Work could not read native fullscreen state",error)}
    };
    nativeWindow.onResized(syncFullscreen).then(syncFullscreen).catch((error)=>{
      console.warn("Molis Work could not observe native window resize",error);
    });
  }
})();`;

/** Shell ports consumed by the Host's Workbench renderer for both browser and native pages. */
export const desktopWorkbenchRendererPorts = {
  bootstrapScript: NATIVE_DESKTOP_BOOTSTRAP_SCRIPT,
};
