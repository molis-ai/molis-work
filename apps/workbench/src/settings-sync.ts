import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {SYNC_COMPARISON_SCRIPT} from './settings-sync-comparison.js';
import {SYNC_PROJECT_RECYCLE_SCRIPT} from './settings-sync-projects.js';
import {SYNC_CLOUD_HISTORY_SCRIPT} from './settings-sync-history.js';

export function renderSyncSettings(_L:(text:string)=>string):string {
  return `<section class="settings-document" data-sync-settings aria-labelledby="settings-title">
    <header class="settings-heading"><h1 id="settings-title">${uiText("workbench.settings-sync.sync")}</h1><p>${uiText("workbench.settings-sync.choose-what-sync-personal-space-turning-sync-off")}</p></header>
    <p data-sync-identity class="settings-muted"></p>
    <p data-sync-status role="status" class="settings-muted mw-loading">${uiText("workbench.settings-sync.loading")}</p>
    <button type="button" class="mw-btn mw-btn--primary" data-sync-login data-unified-account-link hidden>${uiText("workbench.account.sign-in-register")}</button>
    <form data-sync-form hidden><div class="sync-row"><label class="mw-check-row"><input type="checkbox" class="mw-check" data-slot="checkbox" data-sync-automatic><span>${uiText("workbench.settings-sync.automatic-sync-device")}</span></label><span class="settings-muted">${uiText("workbench.settings-sync.only-affects-device-sync-now-remains-available-when")}</span></div><fieldset class="settings-section" data-sync-fields></fieldset>
      <p class="settings-muted" data-sync-quota></p>
      <details class="settings-data-disclosure" data-sync-quota-details><summary>${uiText("workbench.settings-sync.quota-details")}</summary><dl data-sync-quota-rows></dl></details>
      <div class="settings-form-actions"><button type="button" class="mw-btn mw-btn--secondary" data-sync-reload>${uiText("workbench.settings-sync.reload")}</button> <button type="submit" class="mw-btn mw-btn--primary">${uiText("workbench.settings-sync.save-sync-settings")}</button> <button type="button" class="mw-btn mw-btn--secondary" data-sync-run>${uiText("workbench.settings-sync.sync-now")}</button></div>
    </form>
    <div data-sync-conflicts></div><div class="settings-form-actions" data-sync-tools hidden><button type="button" class="mw-btn mw-btn--secondary" data-sync-trash>${uiText("workbench.settings-sync.trash")}</button> <button type="button" class="mw-btn mw-btn--secondary" data-sync-copy-local hidden>${uiText("workbench.settings-sync.copy-local-projects")}</button></div><button type="button" class="mw-btn mw-btn--secondary" data-sync-projects hidden>${uiText("workbench.settings-sync.project-recycle-bin")}</button><div data-sync-history></div>
    <p class="settings-form-error" data-sync-error role="alert" hidden></p>
    <button type="button" class="mw-btn mw-btn--secondary" data-sync-retry hidden>${uiText("common.control.retry")}</button>
  </section>`;
}

export const SYNC_SETTINGS_CLIENT_SCRIPT=String.raw`
(()=>{
  const mounted=new WeakMap();
  const bind=(scope)=>{
    const root=scope.matches?.('[data-sync-settings]')?scope:scope.querySelector('[data-sync-settings]');
    if(!root)return;
    if(mounted.has(root)){mounted.get(root)();return;}
    const readText=globalThis.t.text;
    const form=root.querySelector('[data-sync-form]'),fields=root.querySelector('[data-sync-fields]');
    const status=root.querySelector('[data-sync-status]'),error=root.querySelector('[data-sync-error]'),retry=root.querySelector('[data-sync-retry]');
    let state=null,busy=false,dirty=false,listSnapshot=null,readGeneration=0,loading=false,retryAction;
    const node=(tag,cls,text)=>{const el=document.createElement(tag);el.className=cls;if(text)el.textContent=text;return el;};
    const namespace=(s)=>JSON.stringify([s.plugin_uuid,s.collection_id]);
    // A count or a size fills a whole sentence and the language writes its digits; nothing is joined after the words.
    const countWords=(key,count)=>readText(key,{count:globalThis.numberArg(count,'decimal')});
    const megabytes=(bytes,places)=>globalThis.numberArg(Number((bytes/1e6).toFixed(places)),'decimal');
    const request=(path,body,method,base='/api/sync')=>molisWorkRequest(base+path,{method:method||'GET',headers:state?.policy?.spaceId?{'x-molis-sync-space':state.policy.spaceId}:{},...(body===undefined?{}:{body}),fallback:readText("workbench.settings-sync.sync-temporarily-unavailable")});
    const actionButton=(label,run)=>{const el=node('button','mw-btn mw-btn--secondary',label);el.type='button';el.addEventListener('click',()=>{if(!root.isConnected)return;try{Promise.resolve(run()).catch(failure=>{if(root.isConnected){error.hidden=false;error.textContent=failure.message;}});}catch(failure){error.hidden=false;error.textContent=failure.message;}});return el;};
    const button=(key,run)=>actionButton(readText(key),run);
    const sheet=(title,body,actions,progress)=>{
      const spaceId=state?.policy?.spaceId;
      const dialog=node('dialog','mw-dialog mw-dialog--form'),shell=node('div','mw-form mw-dialog__shell'),header=node('header','mw-form__header');dialog.dataset.syncDialog='';
      const heading=node('h2','',readText(title));
      if(progress){
        const group=node('div','');
        group.append(heading,progress);
        header.append(group);
      }else header.append(heading);
      const main=node('div','mw-form__body');main.append(body);const footer=node('footer','mw-form__footer'),problem=node('p','settings-form-error');problem.setAttribute('role','alert');problem.hidden=true;main.append(problem);
      for(const [label,run] of actions){
        const action=actionButton(label,async()=>{
          const otherButtons=[...footer.querySelectorAll('button')].filter(el=>el!==action);
          otherButtons.forEach(el=>el.disabled=true);
          problem.hidden=true;
          try{
            await globalThis.molisBusy(action,async()=>{
              if(state?.policy?.spaceId!==spaceId)throw new Error(readText("workbench.settings-sync.account-has-changed-please-reopen-view"));
              if((await run())!==false)dialog.close();
            });
          }catch(error){
            problem.textContent=error.message;
            problem.hidden=false;
          }finally{
            otherButtons.forEach(el=>el.disabled=false);
          }
        });
        footer.append(action);
      }
      const cancel=node('button','mw-btn mw-btn--secondary',readText("common.control.cancel"));cancel.type='button';cancel.addEventListener('click',()=>dialog.close());footer.append(cancel);shell.append(header,main,footer);dialog.append(shell);document.body.append(dialog);
      const observer=new MutationObserver(()=>{if(!root.isConnected)dialog.close();});
      for(let ancestor=root.parentElement;ancestor&&ancestor!==document.body;ancestor=ancestor.parentElement){observer.observe(ancestor,{childList:true});if(ancestor.matches('[data-settings-stage-body],main'))break;}
      dialog.addEventListener('close',()=>{observer.disconnect();dialog.remove();},{once:true});dialog.showModal();cancel.focus();return dialog;
    };
    const confirmPermanent=(run)=>new Promise(resolve=>{
      let confirmed=false;
      const notice=node('p','settings-muted',readText("workbench.settings-sync.confirm-permanent-cleanup"));
      const dialog=sheet("workbench.settings-sync.permanent-cleanup",notice,[[readText("workbench.settings-sync.confirm-cleanup"),async()=>{await run();confirmed=true;}]]);
      dialog.addEventListener('close',()=>resolve(confirmed),{once:true});
    });
    // Keep the first paint small. Expansion uses the exact version already inspected, without another request.
    const appendVersion=(body,text,previewLabel)=>{
      const limit=20000,pre=node('pre','settings-connection-output',text.length>limit?text.slice(0,limit)+'\n… '+readText(previewLabel):text);
      body.append(pre);
      if(text.length>limit){
        const expand=button("workbench.settings-sync-comparison.expand-full-content",()=>{pre.textContent=text;expand.remove();});
        body.append(expand);
      }
    };
    ${SYNC_COMPARISON_SCRIPT}
    const withConflictProgress=async(progress,spaceId,work)=>{
      const control=new AbortController(),dialog=progress.closest('dialog');
      let timer;
      const stop=()=>{
        control.abort();
        clearTimeout(timer);
        progress.hidden=true;
        progress.textContent='';
      };
      const poll=async()=>{
        if(control.signal.aborted)return;
        try{
          if(document.hidden)return;
          const syncing=readText("workbench.settings-sync.syncing");
          if(progress.hidden){
            progress.textContent=syncing;
            progress.hidden=false;
          }
          const value=await molisWorkRequest('/api/sync?view=indicator',{headers:{'x-molis-sync-space':spaceId},signal:control.signal});
          const transfer=value?.transfer;
          if(control.signal.aborted||state?.policy?.spaceId!==spaceId||!value?.running||!(transfer?.total>0))return;
          const fraction=Math.floor(100*transfer.done/transfer.total)/100;
          const text=readText("workbench.settings-sync.syncing-percent",{percent:globalThis.numberArg(fraction,'percent')});
          if(progress.textContent!==text)progress.textContent=text;
        }catch{
          // The confirmation request reports its own outcome.
        }finally{
          if(!control.signal.aborted)timer=setTimeout(poll,1000);
        }
      };
      dialog.addEventListener('close',stop,{once:true});
      timer=setTimeout(poll,250);
      try{return await work();}
      finally{
        dialog.removeEventListener('close',stop);
        stop();
      }
    };
    const compare=async(collection,item,recovery=false)=>{
      try{
        const ns=namespace(collection.selection),spaceId=state?.policy?.spaceId,path=recovery?'/recovery?id='+encodeURIComponent(item.id):'/conflict?key='+encodeURIComponent(item.key);
        const view=await request(path+'&namespace='+encodeURIComponent(ns));if(!root.isConnected||!view||state?.policy?.spaceId!==spaceId)return;
        const body=comparison(view,collection);
        const progress=recovery?null:node('p','');
        if(progress){
          progress.hidden=true;
          progress.setAttribute('role','status');
          progress.dataset.syncConflictProgress='';
        }
        const choose=choice=>()=>act(()=>{
          const work=()=>request(recovery?'/restore-recovery':'/resolve',{namespace:ns,key:item.key,id:item.id,choice,revision:view.revision,state:view.state},'POST');
          return progress&&choice==='remote'?withConflictProgress(progress,spaceId,work):work();
        },false,true);
        sheet(recovery?"workbench.settings-sync.restore-retained-version":"workbench.settings-sync.compare-conflicting-versions",body,[[readText("workbench.settings-sync.keep-local-version"),choose('local')],[readText("workbench.settings-sync.use-cloud-version"),choose('remote')]],progress);
      }catch(failure){error.hidden=false;error.textContent=failure.message;}
    };
    ${SYNC_CLOUD_HISTORY_SCRIPT}
    ${SYNC_PROJECT_RECYCLE_SCRIPT}
    let structure=null;
    const collectionInputs=[],collectionCounts=[],conflictGroups=new Map();
    const renderLists=(data,draft)=>{
      const shape=JSON.stringify([data.policy.spaceId,document.documentElement?.lang,data.collections.map(c=>[namespace(c.selection),c.title,c.group])]);
      const rebuild=structure!==shape;
      structure=shape;
      const conflicts=root.querySelector('[data-sync-conflicts]');
      if(rebuild){
        collectionInputs.length=0;collectionCounts.length=0;conflictGroups.clear();
        conflicts.replaceChildren();
      }
      const selected=new Set(data.policy.selections.map(namespace));
      if(rebuild)fields.replaceChildren(node('legend','',readText("workbench.settings-sync.content-sync")));
      const groups=[[readText("workbench.settings-sync.group-platform"),item=>item.group==='platform'],[readText("workbench.settings-sync.group-plugins"),item=>item.group!=='platform']];
      for(const [groupLabel,match] of groups){
        // A collection that follows another choice (a plugin's fixed versions follow 成果及固定版本) is counted there and chosen there.
        const items=data.collections.map((item,index)=>[index,item]).filter(([,item])=>!item.follows&&match(item));
        if(!items.length)continue;
        if(rebuild)fields.append(node('p','settings-muted',groupLabel));
        for(const [index,item] of items){
          if(rebuild){
            const row=node('div','sync-row'),label=node('label','mw-check-row');
            const input=node('input','mw-check');input.type='checkbox';input.dataset.slot='checkbox';input.dataset.collection=String(index);
            const count=node('span','settings-muted');
            label.append(input,node('span','',item.title));row.append(label,count);fields.append(row);
            collectionInputs[index]=input;collectionCounts[index]=count;
          }
          const ns=namespace(item.selection);
          const checked=draft?.get(ns) ?? selected.has(ns);
          if(collectionInputs[index].checked!==checked)collectionInputs[index].checked=checked;
          const counted=[item,...data.collections.filter(row=>row.follows&&namespace(row.follows)===ns)],total=key=>counted.reduce((sum,row)=>sum+row[key],0);
          const waiting=total('waitingCount');
          const countText=countWords("workbench.settings-sync.pending-upload",total('pending'))+' · '+countWords("workbench.settings-sync.conflict",total('decisionCount'))+(waiting?' · '+countWords("workbench.settings-sync.waiting-linked-assets",waiting):'');
          if(collectionCounts[index].textContent!==countText)collectionCounts[index].textContent=countText;
        }
      }
      const conflictRow=(collection,item)=>{
        const row=node('section','settings-section');row.append(node('h2','',collection.title+' · '+(item.title||readText("workbench.settings-sync.object-id",{id:String(item.key).slice(-24)}))),node('p','',item.reason));
        const details=node('details','settings-data-disclosure');details.append(node('summary','',readText("workbench.settings-sync.asset-identity")),node('code','',item.key));row.append(details);
        if(item.waiting){
          const b=node('button','mw-btn mw-btn--secondary',readText("workbench.settings-sync.retry-sync"));b.type='button';
          b.addEventListener('click',()=>act(()=>request('/run',{},'POST')));row.append(b);return row;
        }
        row.append(button("workbench.settings-sync.compare-versions",()=>compare(collection,item)));
        return row;
      };
      let previous;
      for(const collection of data.collections){
        const ns=namespace(collection.selection);
        const signature=JSON.stringify([collection.conflicts,collection.nextConflict,collection.partitions,collection.failures,selected.has(ns),data.policy.revision]);
        const old=conflictGroups.get(ns);
        if(old?.signature===signature){previous=old.nodes.at(-1)||previous;continue;}
        for(const element of old?.nodes||[])element.remove();
        const group={signature,nodes:[]};
        conflictGroups.set(ns,group);
        const rows=group.nodes;
        const partitions=collection.partitions||[],space=data.policy.spaceId;
        let filter,body,partition='',pageRead=0;
        const live=(token,generation)=>root.isConnected&&conflictGroups.get(ns)===group&&token===pageRead&&readGeneration===generation&&state?.policy?.spaceId===space;
        const queryPage=(cursor)=>{
          const query=new URLSearchParams({namespace:ns});
          if(partition)query.set('partition',partition);
          if(cursor){query.set('after',cursor.key);query.set('waiting',String(cursor.waiting));query.set('snapshot',cursor.snapshot);}
          return request('/conflicts?'+query);
        };
        const pageNodes=(page)=>{
          const nodes=page.conflicts.map(item=>conflictRow(collection,item));
          if(!page.nextConflict)return nodes;
          const more=button("workbench.settings-sync.load-more",async()=>{
            if(more.disabled||busy)return;
            more.disabled=true;
            const token=++pageRead,generation=readGeneration;
            try{
              const next=await queryPage(page.nextConflict);
              if(!live(token,generation)||!more.isConnected)return;
              if(next.available===false){render(next);return;}
              if(next.restarted&&!body){
                const fresh=await request('');
                if(live(token,generation))render(fresh);
                return;
              }
              const extra=pageNodes(next);
              if(next.restarted)body.replaceChildren(...extra);
              else {
                more.before(...extra);
                if(!body)rows.splice(rows.indexOf(more),1,...extra);
                more.remove();
              }
            }catch(failure){if(live(token,generation)){error.hidden=false;error.textContent=failure.message;}}
            finally{more.disabled=busy;}
          });
          nodes.push(more);
          return nodes;
        };
        if(partitions.length>1){
          const label=node('label','mw-check-row',collection.title+' · '+readText("workbench.sessions.filter-projects"));
          filter=node('select','');
          for(const option of [{id:'',title:readText("workbench.authorization.all-projects")},...partitions]){
            const entry=node('option','',option.title);entry.value=option.id;filter.append(entry);
          }
          body=node('div','');label.append(filter);rows.push(label,body);body.append(...pageNodes(collection));
          filter.addEventListener('change',async()=>{
            const token=++pageRead,generation=++readGeneration;
            partition=filter.value;body.hidden=true;
            try{
              const page=await queryPage();
              if(!live(token,generation))return;
              if(page.available===false){render(page);return;}
              const items=pageNodes(page);
              body.replaceChildren(...(items.length?items:[node('p','settings-muted',readText("workbench.agent-question-card.no-matches"))]));
              group.displayedPartition=partition;
            }catch(failure){
              if(live(token,generation)){partition=filter.value=group.displayedPartition||'';error.hidden=false;error.textContent=failure.message;}
            }finally{if(pageRead===token){body.hidden=false;if(!live(token,generation))partition=filter.value=group.displayedPartition||'';}}
          });
        }else rows.push(...pageNodes(collection));
        for(const item of collection.failures||[]){const row=node('section','settings-section');row.append(node('h2','',readText("workbench.settings-sync.items-needing-attention")),node('p','',item.reason),node('code','',item.key),button("workbench.settings-sync.retry-item",()=>act(()=>request('/retry-item',{namespace:ns,key:item.key,direction:item.direction},'POST'))));rows.push(row);}
        if(rows.length){
          if(rebuild||!conflicts.firstChild)conflicts.append(...rows);
          else if(previous)previous.after(...rows);
          else conflicts.firstChild.before(...rows);
          previous=rows.at(-1);
        }
      }
      if(!rebuild)return;
      const history=root.querySelector('[data-sync-history]');history.replaceChildren();
      const retained=node('details','settings-data-disclosure');retained.append(node('summary','',readText("workbench.settings-sync.retained-versions")));history.append(retained);
      for(const collection of data.collections){const entry=node('div','sync-row');entry.append(node('span','',collection.title),button("workbench.settings-sync.cloud-history",()=>cloudHistory(collection)),button("workbench.settings-sync.local-history",async()=>{try{const response=await request('/recoveries?namespace='+encodeURIComponent(namespace(collection.selection)));const body=node('div','');if(!response.items.length)body.append(node('p','settings-muted',readText("workbench.settings-sync.no-retained-versions")));for(const item of response.items)body.append(node('p','',item.key),button("workbench.settings-sync.view-restore",()=>compare(collection,item,true)));sheet("workbench.settings-sync.local-history",body,[]);}catch(failure){error.hidden=false;error.textContent=failure.message;}}));retained.append(entry);}
    };
    const render=(data)=>{
      const draft=dirty && state?.policy?.spaceId===data.policy?.spaceId && state?.policy?.revision===data.policy?.revision
        ? new Map([...fields.querySelectorAll('[data-collection]')].map(input=>[namespace(state.collections[Number(input.dataset.collection)].selection),input.checked])) : null;
      if(state?.policy?.spaceId&&data.policy?.spaceId!==state.policy.spaceId){
        document.querySelectorAll('[data-sync-dialog]').forEach(dialog=>dialog.close());
        quotaDetails.open=false;quotaRows.replaceChildren();
      }
      const identity=root.querySelector('[data-sync-identity]');identity.style.overflowWrap='anywhere';
      identity.textContent=data.available?readText("workbench.settings-sync.space-space-device-device",{space:[document.querySelector('[data-personal-name]')?.textContent?.trim(),data.policy.spaceId].filter(Boolean).join(' · '),device:data.device_label||readText("workbench.settings-sections.this-device")}):'';
      root.querySelector('[data-sync-login]').hidden=data.loginRequired!==true;
      root.querySelector('[data-sync-copy-local]').hidden=data.copyAvailable!==true;
      state=data;form.hidden=!data.available;status.classList.remove('mw-loading');
      root.querySelector('[data-sync-tools]').hidden=!data.available;root.querySelector('[data-sync-projects]').hidden=!data.available;
      if(!data.available){listSnapshot=null;structure=null;conflictGroups.clear();fields.replaceChildren();status.textContent=data.loginRequired?readText("workbench.settings-sync.local-sign-in"):data.reason;root.querySelector('[data-sync-conflicts]').replaceChildren();root.querySelector('[data-sync-history]').replaceChildren();return;}
      root.querySelector('[data-sync-quota]').textContent=data.quota?readText("workbench.settings-sync.cloud-storage",{used:megabytes(data.quota.usedBytes,2),limit:megabytes(data.quota.limitBytes,0)}):'';
      root.querySelector('[data-sync-automatic]').checked=data.device.automatic===true;
      const progress=data.progress,tx=data.transfer;
      status.dataset.syncComplete=String(progress.complete);
      status.textContent=data.running?(tx&&tx.total>0?readText("workbench.settings-sync.syncing-progress",{done:megabytes(tx.done,1),total:megabytes(tx.total,1)}):readText("workbench.settings-sync.syncing")):!progress.selected?readText("workbench.settings-sync.choose-content-sync"):progress.complete?readText("workbench.settings-sync.selected-content-synced-last-check"):data.error||progress.conflicts||progress.waiting||progress.failures||progress.unavailable?readText("workbench.settings-sync.sync-not-complete"):progress.pending?readText("workbench.settings-sync.waiting-sync"):readText("workbench.settings-sync.sync-has-not-started");
      const counts=[
        progress.pending&&countWords("workbench.settings-sync.pending-upload",progress.pending),
        progress.conflicts&&countWords("workbench.settings-sync.conflict",progress.conflicts),
        progress.waiting&&countWords("workbench.settings-sync.waiting-linked-assets",progress.waiting),
        progress.failures&&countWords("workbench.settings-sync.items-needing-attention-count",progress.failures),
        progress.unavailable&&countWords("workbench.settings-sync.unavailable-collections",progress.unavailable),
      ].filter(Boolean);
      if(counts.length)status.textContent+=' · '+counts.join(' · ');
      if(data.lastSuccess)status.textContent+=' · '+readText("workbench.settings-sync.last-completed",{time:{kind:"date",at:data.lastSuccess,style:"datetime-with-seconds"}});
      const snapshot=JSON.stringify([document.documentElement?.lang,data.policy,data.collections]);
      if(snapshot!==listSnapshot||draft){
        renderLists(data,draft);
        listSnapshot=snapshot;
      }
      error.hidden=!data.error;error.textContent=data.error?data.error:'';
    };
    const act=async(work,deviceOnly=false,propagate=false,onRetry=()=>dirty?form.requestSubmit():load())=>{
      if(busy){if(propagate)throw new Error(readText("workbench.settings-sync.syncing"));return;}busy=true;retryAction=onRetry;readGeneration++;error.hidden=true;retry.hidden=true;
      root.querySelectorAll('button,input').forEach(el=>el.disabled=true);
      try{const data=await work();if(!root.isConnected)return;if(deviceOnly){state.device=data.device;root.querySelector('[data-sync-automatic]').checked=data.device.automatic===true;}else{if(dirty)listSnapshot=null;dirty=false;render(data);}}
      catch(failure){if(root.isConnected){error.textContent=failure.message;error.hidden=false;retry.hidden=false;status.dataset.syncComplete='false';status.textContent=readText("workbench.settings-sync.sync-temporarily-unavailable");status.classList.remove('mw-loading');}if(propagate)throw failure;}
      finally{busy=false;root.querySelectorAll('button,input').forEach(el=>el.disabled=false);}
    };
    const load=async()=>{
      if(loading||busy||dirty)return;
      loading=true;
      const generation=readGeneration;
      try{
        const data=await request('');
        if(!root.isConnected||generation!==readGeneration)return;
        render(data);retry.hidden=true;
      }catch(failure){
        if(!root.isConnected||generation!==readGeneration)return;
        retryAction=load;error.textContent=failure.message;error.hidden=false;retry.hidden=false;
        status.dataset.syncComplete='false';status.textContent=readText("workbench.settings-sync.sync-temporarily-unavailable");status.classList.remove('mw-loading');
      }finally{loading=false;}
    };mounted.set(root,load);
    form.addEventListener('change',event=>{if(event.target.matches('[data-sync-automatic]'))return;dirty=true;readGeneration++;});
    root.querySelector('[data-sync-automatic]').addEventListener('change',event=>{
      const automatic=event.target.checked,previous=state.device.automatic===true;
      void act(async()=>{try{return await request('/device',{automatic},'PUT');}catch(error){event.target.checked=previous;throw error;}},true);
    });
    form.addEventListener('submit',event=>{event.preventDefault();if(!state?.available)return;
      const selections=[...state.unavailable,...[...fields.querySelectorAll('input:checked')].map(input=>state.collections[Number(input.dataset.collection)].selection)];
      void act(()=>request('/policy',{...state.policy,selections},'PUT'),false,false,()=>form.requestSubmit());
    });
    const runNow=()=>{
      if(dirty){error.textContent=readText("workbench.settings-sync.save-before-syncing");error.hidden=false;return;}
      if(!busy){status.dataset.syncComplete='false';status.textContent=readText("workbench.settings-sync.syncing");}
      void act(()=>request('/run',{},'POST'),false,false,runNow);
    };
    root.querySelector('[data-sync-run]').addEventListener('click',runNow);
    const reload=()=>act(()=>request(''),false,false,reload);
    root.querySelector('[data-sync-reload]').addEventListener('click',reload);
    const quotaDetails=root.querySelector('[data-sync-quota-details]'),quotaRows=root.querySelector('[data-sync-quota-rows]');
    let quotaRead=0;
    quotaDetails.addEventListener('toggle',async()=>{
      const generation=++quotaRead;
      const activeSpace=state?.policy?.spaceId;
      if(!quotaDetails.open||!activeSpace)return;
      quotaRows.replaceChildren(node('dd','settings-muted',readText("workbench.settings-sync.loading")));
      try{
        const breakdown=await request('/quota');
        if(generation!==quotaRead||!root.isConnected||!quotaDetails.open||state?.policy?.spaceId!==activeSpace)return;
        const rows=[
          [readText("workbench.settings-sync.quota-current"),breakdown.currentBytes],[readText("workbench.settings-sync.quota-trash"),breakdown.trashBytes],
          [readText("workbench.settings-sync.quota-history"),breakdown.historyBytes],[readText("workbench.settings-sync.quota-attachments"),breakdown.reservedAttachmentBytes],
        ];
        if(!rows.every(([,bytes])=>Number.isSafeInteger(bytes)&&bytes>=0))throw new Error('INVALID_QUOTA_BREAKDOWN');
        quotaRows.replaceChildren(...rows.flatMap(([label,bytes])=>[node('dt','',label),node('dd','settings-muted',readText("workbench.settings-sync.megabytes",{size:megabytes(bytes,2)}))]));
      }catch{
        if(generation===quotaRead&&root.isConnected&&quotaDetails.open&&state?.policy?.spaceId===activeSpace)quotaRows.replaceChildren(node('dd','settings-muted',readText("workbench.settings-sync.sync-temporarily-unavailable")));
      }
    });
    root.querySelector('[data-sync-trash]').addEventListener('click',async()=>{
      try{
        const body=node('div',''),dialog=sheet("workbench.settings-sync.trash",body,[]);let before;
        const load=async()=>{const response=await request('/trash'+(before===undefined?'':'?before='+before));if(!dialog.isConnected)return;
          if(!response.items.length&&!body.children.length)body.append(node('p','settings-muted',readText("workbench.settings-sync.trash-empty")));
          for(const item of response.items){const row=node('section','settings-section');row.append(historyKey(item.key,item.title),node('p','settings-muted',readText("workbench.settings-sync.keep-until",{time:{kind:"date",at:item.expiresAt,style:"datetime-with-seconds"}})));
            const restore=button("workbench.settings-sync.restore",()=>act(()=>request('/restore-trash',{namespace:item.namespace,key:item.key,revision:item.revision,operationId:crypto.randomUUID()},'POST'),false,true).then(()=>{row.remove();}));
            restore.disabled=item.canRestore===false;
            if(restore.disabled)restore.title=readText("common.error.team-policy-denied");
            row.append(restore);
            if(response.permanentCleanup===true){
              const purge=button("workbench.settings-sync.permanent-cleanup",()=>confirmPermanent(async()=>{
                const {namespace,key,revision}=item;
                await act(()=>request('/purge-trash',{namespace,key,revision,confirm:true},'POST'),false,true);row.remove();
              }));
              purge.disabled=item.canPurge===false;
              if(purge.disabled)purge.title=readText("common.error.team-policy-denied");
              row.append(purge);
            }
            else row.append(node('p','settings-muted',readText("workbench.settings-sync.permanent-cleanup-not-available-yet-retained-content-still")));
            body.append(row);}
          if(response.more){before=response.next;const more=button("workbench.settings-sync.load-more",()=>{more.remove();void load();});body.append(more);}
        };await load();
      }catch(failure){error.hidden=false;error.textContent=failure.message;}
    });
    root.querySelector('[data-sync-copy-local]').addEventListener('click',async()=>{
      try{
        const title="workbench.settings-sync.copy-local-projects";
        const {projects}=await request('/copy/projects'),body=node('div','');
        if(!root.isConnected)return;
        if(!projects.length){body.append(node('p','settings-muted',readText("workbench.settings-sync.copy-local-empty")));sheet(title,body,[]);return;}
        for(const p of projects){const l=node('label','mw-check-row'),c=node('input','mw-check');c.type='checkbox';c.value=p.project_id;l.append(c,node('span','',p.display_name));body.append(l);}
        sheet(title,body,[[readText("workbench.settings-sync.copy-preview"),async()=>{
          const ids=[...body.querySelectorAll('input:checked')].map(el=>el.value),res=await request('/copy/preview',{projectIds:ids},'POST'),op=crypto.randomUUID();
          const pBody=node('p','settings-muted',readText("workbench.settings-sync.copy-summary",{projects:res.projects.length}));
          sheet("workbench.settings-sync.copy-local-projects",pBody,[[readText("workbench.settings-sync.copy-confirm"),async()=>{await request('/copy/execute',{projectIds:ids,fingerprint:res.preview.fingerprint,operationId:op},'POST');load();}]]);
        }]]);
      }catch(failure){error.hidden=false;error.textContent=failure.message;}
    });
    retry.addEventListener('click',()=>retryAction?.());load();
    const refreshIfIdle=()=>{if(!root.isConnected){stopStream();return;}if(!document.hidden&&root.getClientRects().length&&!busy&&!dirty&&retry.hidden&&!root.contains(document.activeElement))void load();};
    let lost=false;
    const stream=globalThis.molisWorkSubscribeShellEvents?.({
      frame(frame){if(frame.kind==='reset'||frame.kind==='platform'&&frame.topic==='sync')refreshIfIdle();},
      status(state){if(state==='lost')lost=true;else if(state==='open'&&lost){lost=false;refreshIfIdle();}},
    });
    const onVisible=()=>{if(!root.isConnected){stopStream();return;}if(!document.hidden)refreshIfIdle();};
    const stopStream=()=>{stream?.close();document.removeEventListener?.('visibilitychange',onVisible);};
    document.addEventListener('visibilitychange',onVisible);
    globalThis.addEventListener?.('pagehide',stopStream,{once:true});
  };
  bind(document);document.addEventListener('molis-work:settings-embed',event=>bind(event.detail?.root||document));
})();`;
