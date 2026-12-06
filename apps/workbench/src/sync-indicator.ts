export const SYNC_INDICATOR_SCRIPT=String.raw`
(()=>{
 if(!document.querySelector('[data-sync-indicator]'))return;
 const readText=globalThis.t.text,control=new AbortController();let busy=false,again=false,running=false;
 const paint=(phase,label,detail)=>{for(const el of document.querySelectorAll('[data-sync-indicator]')){el.hidden=false;el.dataset.syncPhase=phase;el.querySelector('[data-sync-indicator-label]').textContent=readText(label);el.title=readText("workbench.sync-indicator.view-synchronization-details")+' · '+(detail||readText(label));}};
 const load=async()=>{
  if(control.signal.aborted||document.hidden)return;if(busy){again=true;return;}busy=true;again=false;
  try{
   if(!navigator.onLine){running=false;paint('offline',"workbench.sync-indicator.offline");return;}
   const value=await molisWorkRequest('/api/sync?view=indicator',{signal:control.signal,fallback:readText("workbench.sync-indicator.sync-temporarily-unavailable")});if(control.signal.aborted||document.hidden)return;
   const available=Boolean(value.available)||value.expired===true;running=value?.running===true;
   if(value.expired===true){paint('paused',"workbench.sync-indicator.paused",readText("workbench.sync-indicator.paused-sign-in"));return;}
   if(!available){document.querySelectorAll('[data-sync-indicator]').forEach(el=>el.hidden=true);return;}
   const p=value.progress,tx=value.transfer;
   const state=running?['syncing',"workbench.sync-indicator.syncing"]:p.unavailable?['failed',"workbench.sync-indicator.sync-temporarily-unavailable"]:p.conflicts?['conflict',"workbench.sync-indicator.sync-conflict"]:p.failures||value.error?['failed',"workbench.sync-indicator.sync-not-complete"]:p.waiting?['waiting',"workbench.sync-indicator.waiting-linked-assets"]:p.pending?['pending',"workbench.sync-indicator.waiting-sync"]:p.complete?['complete',"workbench.sync-indicator.synced-last-check"]:['idle',"workbench.sync-indicator.sync-has-not-started"];
   const xfer=running&&tx&&tx.total>0?' '+(tx.done/1e6).toFixed(1)+'/'+(tx.total/1e6).toFixed(1)+' MB':'';
   paint(state[0],state[1],value.error||(xfer?readText("workbench.sync-indicator.syncing")+xfer:value.lastSuccess?readText("workbench.sync-indicator.last-completed")+' '+readText("common.generated.formatted",{value:{kind:"date",at:value.lastSuccess,style:"datetime-with-seconds"}}):''));
  }catch{running=false;if(!control.signal.aborted)paint(navigator.onLine?'failed':'offline',navigator.onLine?"workbench.sync-indicator.sync-temporarily-unavailable":"workbench.sync-indicator.offline");}
  finally{busy=false;if(again)void load();}
 };
 // The Home says when the sync status changed (a cycle started or ended, bytes moved, a local change waits, a setting was saved):
 // one platform frame on the shell's event stream, and the indicator reads it again. Nothing is polled.
 let lost=false;
 const stream=globalThis.molisWorkSubscribeShellEvents?.({
  frame(frame){if(frame.kind==='reset'||frame.kind==='platform'&&frame.topic==='sync')void load();},
  status(state){if(state==='lost')lost=true;else if(state==='open'&&lost){lost=false;void load();}},
 });
 window.addEventListener('online',load,{signal:control.signal});window.addEventListener('offline',()=>paint('offline',"workbench.sync-indicator.offline"),{signal:control.signal});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)void load();},{signal:control.signal});
 window.addEventListener('pagehide',()=>{control.abort();stream?.close();},{once:true});void load();
})();`;
