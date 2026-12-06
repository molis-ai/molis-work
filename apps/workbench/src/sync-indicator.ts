export const SYNC_TRANSFER_TEXT_SCRIPT=String.raw`
 const transferText=(label,tx)=>{
  const text=readText(label);
  if(!(tx?.total>0))return text;
  const megabytes=bytes=>({kind:"number",number:Math.round(bytes/100000)/10});
  return readText("workbench.sync-indicator.transfer-progress",{status:text,done:megabytes(tx.done),total:megabytes(tx.total)});
 };
`;

export const SYNC_INDICATOR_SCRIPT=String.raw`
(()=>{
 if(!document.querySelector('[data-sync-indicator]'))return;
 const readText=globalThis.t.text,control=new AbortController();let timer,busy=false,available=true,running=false;
 ${SYNC_TRANSFER_TEXT_SCRIPT}
 const paint=(phase,label,detail,transfer)=>{for(const el of document.querySelectorAll('[data-sync-indicator]')){el.hidden=false;el.dataset.syncPhase=phase;el.querySelector('[data-sync-indicator-label]').textContent=transferText(label,transfer);el.title=readText("workbench.sync-indicator.view-synchronization-details")+' · '+(detail||transferText(label,transfer));}};
 const load=async()=>{
  clearTimeout(timer);if(busy||control.signal.aborted||document.hidden)return;busy=true;
  try{
   if(!navigator.onLine){running=false;paint('offline',"workbench.sync-indicator.offline");return;}
   const value=await molisWorkRequest('/api/sync?view=indicator',{signal:control.signal,fallback:readText("workbench.sync-indicator.sync-temporarily-unavailable")});if(control.signal.aborted||document.hidden)return;
   available=Boolean(value.available)||value.expired===true;running=value?.running===true;
   if(value.expired===true){paint('paused',"workbench.sync-indicator.paused",readText("workbench.sync-indicator.paused-sign-in"));return;}
   if(!available){document.querySelectorAll('[data-sync-indicator]').forEach(el=>el.hidden=true);return;}
   const p=value.progress,tx=value.transfer;
   const syncing=value.continuing?"workbench.sync-indicator.continuing":"workbench.sync-indicator.syncing";
   const state=running?['syncing',syncing]:p.unavailable?['failed',"workbench.sync-indicator.sync-temporarily-unavailable"]:p.conflicts?['conflict',"workbench.sync-indicator.sync-conflict"]:value.error?['failed',"workbench.sync-indicator.sync-not-complete"]:p.failures?['waiting',"workbench.sync-indicator.items-needing-attention"]:p.waiting?['waiting',"workbench.sync-indicator.waiting-linked-assets"]:p.pending?['pending',"workbench.sync-indicator.waiting-sync"]:p.complete?['complete',"workbench.sync-indicator.synced-last-check"]:['idle',"workbench.sync-indicator.sync-has-not-started"];
   const problem=value.continuationStalled?readText("workbench.settings-sync.continuation-stalled"):value.error;
   const detail=!running&&(problem||(value.lastSuccess?readText("workbench.sync-indicator.last-completed")+' '+readText("common.generated.formatted",{value:{kind:"date",at:value.lastSuccess,style:"datetime-with-seconds"}}):''));
   paint(state[0],state[1],detail,running?tx:null);
  }catch{running=false;if(!control.signal.aborted)paint(navigator.onLine?'failed':'offline',navigator.onLine?"workbench.sync-indicator.sync-temporarily-unavailable":"workbench.sync-indicator.offline");}
  finally{busy=false;clearTimeout(timer);if(!control.signal.aborted&&!document.hidden&&available)timer=setTimeout(load,running?2000:15000);}
 };
 window.addEventListener('online',load,{signal:control.signal});window.addEventListener('offline',()=>paint('offline',"workbench.sync-indicator.offline"),{signal:control.signal});
 document.addEventListener('visibilitychange',()=>{clearTimeout(timer);if(!document.hidden)void load();},{signal:control.signal});
 window.addEventListener('pagehide',()=>{control.abort();clearTimeout(timer);},{once:true});void load();
})();`;
