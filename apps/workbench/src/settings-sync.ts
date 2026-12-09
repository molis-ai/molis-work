import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import {SYNC_COMPARISON_SCRIPT} from './settings-sync-comparison.js';
import {SYNC_PROJECT_RECYCLE_SCRIPT} from './settings-sync-projects.js';
import {SYNC_CLOUD_HISTORY_SCRIPT} from './settings-sync-history.js';
import { syncSelectionGraph } from './sync-selections.js';
import {SYNC_TRANSFER_TEXT_SCRIPT} from './sync-indicator.js';

export function renderSyncSettings(_L:(text:string)=>string):string {
  return `<section class="settings-document" data-sync-settings aria-labelledby="settings-title">
    <header class="settings-heading"><h1 id="settings-title">${uiText("workbench.settings-sync.sync")}</h1><p>${uiText("workbench.settings-sync.choose-what-sync-personal-space-turning-sync-off")}</p></header>
    <p data-sync-identity class="settings-muted"></p>
    <p data-sync-status role="status" class="settings-muted mw-loading">${uiText("workbench.settings-sync.loading")}</p>
    <button type="button" class="mw-btn mw-btn--primary" data-sync-login data-unified-account-link hidden>${uiText("workbench.account.sign-in-register")}</button>
    <form data-sync-form hidden><div class="sync-row"><label class="mw-check-row"><input type="checkbox" class="mw-check" data-slot="checkbox" data-sync-automatic><span>${uiText("workbench.settings-sync.automatic-sync-device")}</span></label><span class="settings-muted">${uiText("workbench.settings-sync.only-affects-device-sync-now-remains-available-when")}</span></div>
      <fieldset class="settings-section">
        <legend>${uiText("workbench.settings-sync.content-sync")}</legend>
        <div class="settings-form-actions">
          <button type="button" class="mw-btn mw-btn--secondary" data-sync-selection="all">${uiText("workbench.settings-sync.selection-all")}</button>
          <button type="button" class="mw-btn mw-btn--secondary" data-sync-selection="core">${uiText("workbench.settings-sync.selection-core")}</button>
          <button type="button" class="mw-btn mw-btn--secondary" data-sync-selection="none">${uiText("workbench.settings-sync.selection-none")}</button>
        </div>
        <p class="settings-muted" role="status" data-sync-selection-notice hidden></p>
        <p class="settings-muted" data-sync-selection-unavailable hidden>${uiText("workbench.settings-sync.selection-unavailable-preserved")}</p>
        <div data-sync-fields></div>
      </fieldset>
      <p class="settings-muted" data-sync-quota></p>
      <details class="settings-data-disclosure" data-sync-quota-details><summary>${uiText("workbench.settings-sync.quota-details")}</summary><dl data-sync-quota-rows></dl></details>
      <div class="settings-form-actions"><button type="button" class="mw-btn mw-btn--secondary" data-sync-reload>${uiText("workbench.settings-sync.reload")}</button> <button type="submit" class="mw-btn mw-btn--primary">${uiText("workbench.settings-sync.save-sync-settings")}</button> <button type="button" class="mw-btn mw-btn--secondary" data-sync-run>${uiText("workbench.settings-sync.sync-now")}</button></div>
    </form>
    <div data-sync-conflicts></div><div class="settings-form-actions" data-sync-tools hidden><button type="button" class="mw-btn mw-btn--secondary" data-sync-trash>${uiText("workbench.settings-sync.trash")}</button> <button type="button" class="mw-btn mw-btn--secondary" data-sync-copy-local>${uiText("workbench.settings-sync.copy-local-projects")}</button></div><button type="button" class="mw-btn mw-btn--secondary" data-sync-projects hidden>${uiText("workbench.settings-sync.project-recycle-bin")}</button><div data-sync-history></div>
    <p class="settings-form-error" data-sync-error role="alert" hidden></p>
    <button type="button" class="mw-btn mw-btn--secondary" data-sync-retry hidden>${uiText("common.control.retry")}</button>
    <aside data-sync-local-boundary><h3>${uiText("workbench.settings-sync.local-boundary")}</h3><p class="settings-muted">${uiText("workbench.settings-sync.local-details")}</p></aside>
  </section>`;
}

export const SYNC_SETTINGS_CLIENT_SCRIPT=String.raw`
(()=>{
  const mounted=new WeakMap();
  const syncSelectionGraph=${syncSelectionGraph.toString()};
  const bind=(scope)=>{
    const root=scope.matches?.('[data-sync-settings]')?scope:scope.querySelector('[data-sync-settings]');
    if(!root)return;
    if(mounted.has(root)){mounted.get(root)();return;}
    const readText=globalThis.t.text;
    ${SYNC_TRANSFER_TEXT_SCRIPT}
    const runningText=data=>transferText(data.continuing?"workbench.settings-sync.continuing":"workbench.settings-sync.syncing",data.transfer);
    const form=root.querySelector('[data-sync-form]'),fields=root.querySelector('[data-sync-fields]');
    const selectionNotice=root.querySelector('[data-sync-selection-notice]');
    const status=root.querySelector('[data-sync-status]'),error=root.querySelector('[data-sync-error]'),retry=root.querySelector('[data-sync-retry]');
    let state=null,busy=false,dirty=false,listSnapshot=null,readGeneration=0,loading=false,reloadPending=false,retryAction,manualRun=false;
    const node=(tag,cls,text)=>{const el=document.createElement(tag);el.className=cls;if(text)el.textContent=text;return el;};
    const namespace=(s)=>JSON.stringify([s.plugin_id,s.publisher_id,s.publisher_signature,s.collection_id,s.schema_version]);
    const request=(path,body,method,base='/api/sync')=>molisWorkRequest(base+path,{method:method||'GET',headers:state?.policy?.spaceId?{'x-molis-sync-space':state.policy.spaceId}:{},...(body===undefined?{}:{body}),fallback:readText("workbench.settings-sync.sync-temporarily-unavailable")});
    const button=(label,run)=>{const el=node('button','mw-btn mw-btn--secondary',readText(label));el.type='button';el.addEventListener('click',()=>{if(!root.isConnected)return;try{Promise.resolve(run()).catch(failure=>{if(root.isConnected){error.hidden=false;error.textContent=failure.message;}});}catch(failure){error.hidden=false;error.textContent=failure.message;}});return el;};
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
        const action=button(label,async()=>{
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
      const dialog=sheet("workbench.settings-sync.permanent-cleanup",notice,[["workbench.settings-sync.confirm-cleanup",async()=>{await run();confirmed=true;}]]);
      dialog.addEventListener('close',()=>resolve(confirmed),{once:true});
    });
    ${SYNC_COMPARISON_SCRIPT}
    const withConflictProgress=async(progress,spaceId,work)=>{
      const control=new AbortController(),dialog=progress.closest('dialog');
      let reading=false,again=false;
      const stop=()=>{
        control.abort();
        unsubscribe();
        progress.hidden=true;
        progress.textContent='';
      };
      const refresh=async()=>{
        if(reading){again=true;return;}
        if(control.signal.aborted)return;
        try{
          if(document.hidden)return;
          reading=true;
          const syncing=readText("workbench.settings-sync.syncing");
          if(progress.hidden){
            progress.textContent=syncing;
            progress.hidden=false;
          }
          const value=await molisWorkRequest('/api/sync?view=indicator',{headers:{'x-molis-sync-space':spaceId},signal:control.signal});
          const transfer=value?.transfer;
          if(control.signal.aborted||state?.policy?.spaceId!==spaceId||!value?.running||!(transfer?.total>0))return;
          const fraction=Math.floor(100*transfer.done/transfer.total)/100;
          const text=syncing+' '+readText("common.generated.formatted",{value:{kind:"number",number:fraction,style:"percent"}});
          if(progress.textContent!==text)progress.textContent=text;
        }catch{
          // The confirmation request reports its own outcome.
        }finally{
          reading=false;if(again){again=false;void refresh();}
        }
      };
      dialog.addEventListener('close',stop,{once:true});
      const unsubscribe=globalThis.molisWorkObserveSync({connected:()=>dialog.isConnected,active:()=>true,refresh});
      try{const running=work();void refresh();return await running;}
      finally{
        dialog.removeEventListener('close',stop);
        stop();
      }
    };
    const batchResolve=async(collection,choice,stillHere)=>{
      if(busy||!stillHere())return;
      if(dirty)throw new Error(readText("workbench.settings-sync.save-before-syncing"));
      const ns=namespace(collection.selection),space=state.policy.spaceId,policy=state.policy.revision;
      const check=()=>{
        if(!root.isConnected||state?.policy?.spaceId!==space||state.policy.revision!==policy)
          throw new Error(readText("workbench.settings-sync.account-has-changed-please-reopen-view"));
      };
      const keys=new Set(),frozen=[];
      let page=collection;const seen=new Set();
      for(;;){
        check();
        if(!stillHere()||page.restarted||page.available===false)throw new Error(readText("workbench.settings-sync.batch-changed"));
        for(const item of page.conflicts)if(!item.waiting)keys.add(item.key);
        const cursor=page.nextConflict;
        if(!cursor||cursor.waiting||keys.size===collection.decisionCount)break;
        if(seen.has(cursor.key))throw new Error(readText("workbench.settings-sync.batch-changed"));
        seen.add(cursor.key);
        const query=new URLSearchParams({namespace:ns,after:cursor.key,waiting:'false',snapshot:cursor.snapshot});
        page=await request('/conflicts?'+query);
      }
      if(keys.size!==collection.decisionCount)throw new Error(readText("workbench.settings-sync.batch-changed"));
      for(const key of keys){
        check();
        const view=await request('/conflict?'+new URLSearchParams({namespace:ns,key}));
        if(view&&view.state&&Number.isSafeInteger(view.revision))frozen.push({key,revision:view.revision,state:view.state});
      }
      check();
      if(!stillHere()||frozen.length!==keys.size)throw new Error(readText("workbench.settings-sync.batch-changed"));
      const label=choice==='local'?"workbench.settings-sync.batch-local":"workbench.settings-sync.batch-remote";
      const question=node('p','',readText("workbench.settings-sync.batch-confirm",{collection:collection.title,count:{kind:'number',number:frozen.length}}));
      const dialog=sheet(label,question,[[label,async()=>{
        check();
        if(dirty||busy)throw new Error(readText("workbench.settings-sync.batch-changed"));
        let applied=0;
        await act(async()=>{
          for(const item of frozen){
            check();
            if(!dialog.open)break;
            let result;
            try{result=await request('/resolve',{namespace:ns,choice,...item},'POST');}
            catch(failure){
              check();
              const latest=await request('/conflict?'+new URLSearchParams({namespace:ns,key:item.key}));
              if(latest?.available===false||latest?.revision===item.revision&&latest?.state===item.state)throw failure;
              continue; // Never retry a stale choice with a newer revision or state.
            }
            if(!result?.available||result.policy?.spaceId!==space||result.policy.revision!==policy)
              throw new Error(readText("workbench.settings-sync.batch-changed"));
            applied++;
          }
          check();return request('');
        },false,true);
        check();
        if(dialog.open)sheet("workbench.settings-sync.batch-result",node('p','',readText("workbench.settings-sync.batch-summary",{
          applied:{kind:'number',number:applied},skipped:{kind:'number',number:frozen.length-applied}
        })),[]);
      }]]);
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
        sheet(recovery?"workbench.settings-sync.restore-retained-version":"workbench.settings-sync.compare-conflicting-versions",body,[["workbench.settings-sync.keep-local-version",choose('local')],["workbench.settings-sync.use-cloud-version",choose('remote')]],progress);
      }catch(failure){error.hidden=false;error.textContent=failure.message;}
    };
    ${SYNC_CLOUD_HISTORY_SCRIPT}
    ${SYNC_PROJECT_RECYCLE_SCRIPT}
    let structure=null;
    const collectionInputs=[],collectionCounts=[],conflictGroups=new Map();
    const checkedSelections=()=>new Set(state.collections.filter((_,index)=>collectionInputs[index].checked).map(row=>namespace(row.selection)));
    const setSelections=selected=>{
      for(const [index,row] of state.collections.entries())collectionInputs[index].checked=selected.has(namespace(row.selection));
      dirty=true;
      readGeneration++;
    };
    const selectionNote=(key,args)=>{
      selectionNotice.textContent=key?readText(key,args):'';
      selectionNotice.hidden=!key;
    };
    const dependentTitles=keys=>new Intl.ListFormat(document.documentElement?.lang||undefined).format(
      state.collections.filter(row=>keys.includes(namespace(row.selection))).map(row=>row.title)
    );
    const renderLists=(data,draft)=>{
      const shape=JSON.stringify([data.policy.spaceId,document.documentElement?.lang,data.collections.map(c=>[namespace(c.selection),c.title,c.group,c.inactivePlugin])]);
      const rebuild=structure!==shape;
      structure=shape;
      const conflicts=root.querySelector('[data-sync-conflicts]');
      if(rebuild){
        collectionInputs.length=0;collectionCounts.length=0;conflictGroups.clear();
        conflicts.replaceChildren();
      }
      const selected=new Set(data.policy.selections.map(namespace));
      if(rebuild)fields.replaceChildren();
      const groups=[[readText("workbench.settings-sync.group-platform"),item=>item.group==='platform'],[readText("workbench.settings-sync.group-plugins"),item=>item.group!=='platform']];
      for(const [groupLabel,match] of groups){
        const items=data.collections.map((item,index)=>[index,item]).filter(([,item])=>match(item));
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
          const waiting=item.waitingCount;
          const plugin=item.inactivePlugin??item.waitingPlugin;
          const countText=plugin!=null?readText("workbench.settings-sync.enable-plugin",{plugin}):readText("workbench.settings-sync.pending-upload")+' '+item.pending+' · '+readText("workbench.settings-sync.conflict")+' '+item.decisionCount+(waiting?' · '+readText("workbench.settings-sync.waiting-linked-assets")+' '+waiting:'');
          if(collectionCounts[index].textContent!==countText)collectionCounts[index].textContent=countText;
        }
      }
      const conflictRow=(collection,item)=>{
        const row=node('section','settings-section');row.append(node('h2','',collection.title+' · '+(item.title||readText("workbench.settings-sync.object-id",{id:String(item.key).slice(-24)}))),node('p','',item.reason==='sync.singleton-created'?readText("workbench.settings-sync.singleton-created",{collection:collection.title}):item.reason));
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
        const signature=JSON.stringify([collection.decisionCount,collection.conflicts,collection.nextConflict,collection.partitions,collection.failures,selected.has(ns),data.policy.revision]);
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
        let batchActions;
        if(collection.decisionCount>=2){
          const actions=node('div','settings-form-actions');
          const current=()=>conflictGroups.get(ns)===group&&!partition;
          actions.append(node('strong','',collection.title),
            button("workbench.settings-sync.batch-local",()=>batchResolve(collection,'local',current)),
            button("workbench.settings-sync.batch-remote",()=>batchResolve(collection,'remote',current)));
          batchActions=actions;
        }
        if(partitions.length>1){
          const label=node('label','mw-check-row',collection.title+' · '+readText("workbench.sessions.filter-projects"));
          filter=node('select','');
          for(const option of [{id:'',title:readText("workbench.authorization.all-projects")},...partitions]){
            const entry=node('option','',option.title);entry.value=option.id;filter.append(entry);
          }
          body=node('div','');label.append(filter);rows.push(label,body);body.append(...pageNodes(collection));
          filter.addEventListener('change',async()=>{
            const token=++pageRead,generation=++readGeneration;
            partition=filter.value;body.hidden=true; if(batchActions)batchActions.hidden=!!partition;
            try{
              const page=await queryPage();
              if(!live(token,generation))return;
              if(page.available===false){render(page);return;}
              const items=pageNodes(page);
              body.replaceChildren(...(items.length?items:[node('p','settings-muted',readText("workbench.agent-question-card.no-matches"))]));
              group.displayedPartition=partition;
            }catch(failure){
              if(live(token,generation)){partition=filter.value=group.displayedPartition||'';error.hidden=false;error.textContent=failure.message;}
            }finally{if(pageRead===token){body.hidden=false;if(!live(token,generation))partition=filter.value=group.displayedPartition||'';if(batchActions)batchActions.hidden=!!partition;}}
          });
        }else rows.push(...pageNodes(collection));
        if(batchActions)rows.push(batchActions);
        for(const item of collection.failures||[]){const row=node('section','settings-section');row.append(node('h2','',readText("workbench.settings-sync.items-needing-attention")),node('p','',item.payload?readText("workbench.settings-sync.item-payload-too-large",{
          size:{kind:"number",number:item.payload.sizeBytes},
          limit:{kind:"number",number:item.payload.limitBytes/1024},
        }):item.reason),node('code','',item.key),button("workbench.settings-sync.retry-item",()=>act(()=>request('/retry-item',{namespace:ns,key:item.key,direction:item.direction},'POST'))));rows.push(row);}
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
      for(const collection of data.collections){if(collection.inactivePlugin!=null)continue;const entry=node('div','sync-row');entry.append(node('span','',collection.title),button("workbench.settings-sync.cloud-history",()=>cloudHistory(collection)),button("workbench.settings-sync.local-history",async()=>{try{const response=await request('/recoveries?namespace='+encodeURIComponent(namespace(collection.selection)));const body=node('div','');if(!response.items.length)body.append(node('p','settings-muted',readText("workbench.settings-sync.no-retained-versions")));for(const item of response.items)body.append(node('p','',item.key),button("workbench.settings-sync.view-restore",()=>compare(collection,item,true)));sheet("workbench.settings-sync.local-history",body,[]);}catch(failure){error.hidden=false;error.textContent=failure.message;}}));retained.append(entry);}
    };
    const render=(data)=>{
      const draft=dirty && state?.policy?.spaceId===data.policy?.spaceId && state?.policy?.revision===data.policy?.revision
        ? new Map([...fields.querySelectorAll('[data-collection]')].map(input=>[namespace(state.collections[Number(input.dataset.collection)].selection),input.checked])) : null;
      if(state?.policy?.spaceId&&data.policy?.spaceId!==state.policy.spaceId){
        document.querySelectorAll('[data-sync-dialog]').forEach(dialog=>dialog.close());
        quotaRead++;observedQuota=undefined;
        quotaDetails.open=false;quotaRows.replaceChildren();
      }
      const identity=root.querySelector('[data-sync-identity]');identity.style.overflowWrap='anywhere';
      identity.textContent=data.available?readText("workbench.settings-sync.space-space-device-device",{space:[document.querySelector('[data-personal-name]')?.textContent?.trim(),data.policy.spaceId].filter(Boolean).join(' · '),device:data.device_label||readText("workbench.settings-sections.this-device")}):'';
      root.querySelector('[data-sync-login]').hidden=data.loginRequired!==true;
      root.querySelector('[data-sync-copy-local]').textContent=readText(data.teamCopy?'workbench.settings-sync.copy-to-team':'workbench.settings-sync.copy-local-projects');
      state=data;form.hidden=!data.available;status.classList.remove('mw-loading');
      root.querySelector('[data-sync-tools]').hidden=!data.available;root.querySelector('[data-sync-projects]').hidden=!data.available;
      if(!data.available){listSnapshot=null;structure=null;conflictGroups.clear();fields.replaceChildren();status.textContent=data.loginRequired?readText("workbench.settings-sync.local-sign-in"):data.reason;root.querySelector('[data-sync-conflicts]').replaceChildren();root.querySelector('[data-sync-history]').replaceChildren();return;}
      if(observedQuota?.from!==JSON.stringify(data.quota))observedQuota=undefined;
      showQuota(observedQuota ? observedQuota.value : data.quota);
      root.querySelector('[data-sync-automatic]').checked=data.device.automatic===true;
      root.querySelector('[data-sync-selection-unavailable]').hidden=!data.unavailable.length;
      if(!draft)selectionNote();
      const progress=data.progress;
      status.dataset.syncComplete=String(progress.complete);
      status.textContent=data.running?runningText(data):!progress.selected?readText("workbench.settings-sync.choose-content-sync"):progress.complete?readText("workbench.settings-sync.selected-content-synced-last-check"):data.error||progress.conflicts||progress.waiting||progress.failures||progress.unavailable?readText("workbench.settings-sync.sync-not-complete"):progress.pending?readText("workbench.settings-sync.waiting-sync"):progress.inactive?readText("workbench.sync-indicator.waiting-plugin"):readText("workbench.settings-sync.sync-has-not-started");
      const counts=[[readText("workbench.settings-sync.pending-upload"),progress.pending],[readText("workbench.settings-sync.conflict"),progress.conflicts],[readText("workbench.settings-sync.waiting-linked-assets"),progress.waiting],[readText("workbench.settings-sync.items-needing-attention"),progress.failures],[readText("workbench.settings-sync.unavailable-collections"),progress.unavailable]].filter(([,count])=>count).map(([label,count])=>label+' '+count);
      if(counts.length)status.textContent+=' · '+counts.join(' · ');
      if(data.lastSuccess)status.textContent+=' · '+readText("workbench.settings-sync.last-completed")+' '+readText("common.generated.formatted",{value:{kind:"date",at:data.lastSuccess,style:"datetime-with-seconds"}});
      const snapshot=JSON.stringify([document.documentElement?.lang,data.policy,data.collections]);
      if(snapshot!==listSnapshot||draft){
        renderLists(data,draft);
        listSnapshot=snapshot;
      }
      error.hidden=!data.error;
      error.textContent=data.continuationStalled?readText("workbench.settings-sync.continuation-stalled"):data.error||'';
    };
    const act=async(work,deviceOnly=false,propagate=false,onRetry=()=>dirty?form.requestSubmit():load())=>{
      if(busy){if(propagate)throw new Error(readText("workbench.settings-sync.syncing"));return;}busy=true;retryAction=onRetry;readGeneration++;error.hidden=true;retry.hidden=true;
      root.querySelectorAll('button,input').forEach(el=>el.disabled=true);
      try{const data=await work();if(!root.isConnected)return;if(deviceOnly){state.device=data.device;root.querySelector('[data-sync-automatic]').checked=data.device.automatic===true;}else{if(dirty)listSnapshot=null;dirty=false;render(data);}}
      catch(failure){if(root.isConnected){error.textContent=failure.message;error.hidden=false;retry.hidden=false;status.dataset.syncComplete='false';status.textContent=readText("workbench.settings-sync.sync-temporarily-unavailable");status.classList.remove('mw-loading');}if(propagate)throw failure;}
      finally{busy=false;root.querySelectorAll('button,input').forEach(el=>el.disabled=false);}
    };
    const load=async()=>{
      if(busy||dirty)return;
      if(loading){reloadPending=true;return;}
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
      }finally{loading=false;if(reloadPending){reloadPending=false;void load();}}
    };mounted.set(root,load);
    fields.addEventListener('change',event=>{
      const input=event.target,row=state?.collections[Number(input.dataset.collection)];
      if(!row||busy)return;
      const graph=syncSelectionGraph(state.collections),selected=checkedSelections(),id=namespace(row.selection);
      if(input.checked){
        const needed=graph.expand([row.selection]);
        if(!needed.size){
          input.checked=false;
          selectionNote("workbench.settings-sync.selection-dependencies-unavailable");
          return;
        }
        const added=[...needed].filter(key=>!selected.has(key));
        setSelections(new Set([...selected,...needed]));
        if(added.length)selectionNote("workbench.settings-sync.selection-dependencies-added",{items:dependentTitles(added)});
        else selectionNote();
      }else{
        const remaining=graph.exclude(selected,id);
        const removed=[...selected].filter(key=>!remaining.has(key));
        setSelections(remaining);
        if(removed.length)selectionNote("workbench.settings-sync.selection-dependents-removed",{items:dependentTitles(removed)});
        else selectionNote();
      }
    });
    const selectPreset=preset=>{
      if(!state?.available||busy)return;
      const roots=state.collections.filter(row=>preset==='all'||preset==='core'&&row.group==='platform').map(row=>row.selection);
      const selected=syncSelectionGraph(state.collections).expand(roots);
      setSelections(selected);
      selectionNote(roots.some(row=>!selected.has(namespace(row)))?"workbench.settings-sync.selection-dependencies-unavailable":undefined);
    };
    for(const preset of ['all','core','none'])root.querySelector('[data-sync-selection='+preset+']').addEventListener('click',()=>selectPreset(preset));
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
      void act(async()=>{
        manualRun=true;
        try{return await request('/run',{},'POST');}
        finally{manualRun=false;}
      },false,false,runNow);
    };
    root.querySelector('[data-sync-run]').addEventListener('click',runNow);
    const reload=()=>act(()=>request(''),false,false,reload);
    root.querySelector('[data-sync-reload]').addEventListener('click',reload);
    const quotaDetails=root.querySelector('[data-sync-quota-details]'),quotaRows=root.querySelector('[data-sync-quota-rows]');
    const quotaLabel=root.querySelector('[data-sync-quota]');
    let quotaRead=0,observedQuota;
    const showQuota=quota=>{
      quotaLabel.textContent=quota?readText("workbench.settings-sync.cloud-storage")+' '+(quota.usedBytes/1e6).toFixed(2)+' / '+(quota.limitBytes/1e6).toFixed(0)+' MB':'';
    };
    quotaDetails.addEventListener('toggle',async()=>{
      const generation=++quotaRead;
      const activeSpace=state?.policy?.spaceId;
      if(!quotaDetails.open||!activeSpace)return;
      const current=()=>generation===quotaRead&&root.isConnected&&quotaDetails.open&&state?.policy?.spaceId===activeSpace;
      quotaRows.replaceChildren(node('dd','settings-muted',readText("workbench.settings-sync.loading")));
      try{
        const breakdown=await request('/quota');
        if(!current())return;
        const rows=[
          ["workbench.settings-sync.quota-current",breakdown.currentBytes],["workbench.settings-sync.quota-trash",breakdown.trashBytes],
          ["workbench.settings-sync.quota-history",breakdown.historyBytes],["workbench.settings-sync.quota-attachments",breakdown.reservedAttachmentBytes],
        ];
        const validBytes=count=>Number.isSafeInteger(count)&&count>=0;
        const quota=breakdown.quota;
        if(!rows.every(([,bytes])=>validBytes(bytes))||quota!==null&&!(validBytes(quota?.usedBytes)&&validBytes(quota?.limitBytes)))throw new Error('INVALID_QUOTA_BREAKDOWN');
        quotaRows.replaceChildren(...rows.flatMap(([label,bytes])=>[node('dt','',readText(label)),node('dd','settings-muted',(bytes/1000000).toFixed(2)+' MB')]));
        if(quota===null)quotaRows.prepend(node('dd','settings-muted',readText("workbench.settings-sync.sync-temporarily-unavailable")));
        observedQuota={from:JSON.stringify(state.quota),value:quota};
        showQuota(quota);
      }catch{
        if(current())quotaRows.replaceChildren(node('dd','settings-muted',readText("workbench.settings-sync.sync-temporarily-unavailable")));
      }
    });
    root.querySelector('[data-sync-trash]').addEventListener('click',async()=>{
      try{
        const body=node('div',''),dialog=sheet("workbench.settings-sync.trash",body,[]);let before;
        const load=async()=>{const response=await request('/trash'+(before===undefined?'':'?before='+before));if(!dialog.isConnected)return;
          if(!response.items.length&&!body.children.length)body.append(node('p','settings-muted',readText("workbench.settings-sync.trash-empty")));
          for(const item of response.items){const row=node('section','settings-section');row.append(historyKey(item.key,item.title),node('p','settings-muted',readText("workbench.settings-sync.keep-until")+' '+readText("common.generated.formatted",{value:{kind:"date",at:item.expiresAt,style:"datetime-with-seconds"}})));
            row.append(button("workbench.settings-sync.restore",()=>act(()=>request('/restore-trash',{namespace:item.namespace,key:item.key,revision:item.revision,operationId:crypto.randomUUID()},'POST'),false,true).then(()=>{row.remove();})));
            if(response.permanentCleanup===true)row.append(button("workbench.settings-sync.permanent-cleanup",()=>confirmPermanent(async()=>{
              const {namespace,key,revision}=item;
              await act(()=>request('/purge-trash',{namespace,key,revision,confirm:true},'POST'),false,true);row.remove();
            })));
            else row.append(node('p','settings-muted',readText("workbench.settings-sync.permanent-cleanup-not-available-yet-retained-content-still")));
            body.append(row);}
          if(response.more){before=response.next;const more=button("workbench.settings-sync.load-more",()=>{more.remove();void load();});body.append(more);}
        };await load();
      }catch(failure){error.hidden=false;error.textContent=failure.message;}
    });
    const copyNotes=(body,res)=>{
      body.append(node('p','settings-muted',readText(state?.teamCopy?'workbench.settings-sync.team-copy-stays':'workbench.settings-sync.copy-stays')));
      body.append(node('p','settings-muted',readText("workbench.settings-sync.copy-decisions")));
      if(res.unsupportedPlugins.length){
        body.append(node('p','',readText("workbench.settings-sync.copy-unsupported")));
        for(const name of res.unsupportedPlugins)body.append(node('p','settings-muted',name));
      }
    };
    const quantity=number=>({kind:'number',number});
    root.querySelector('[data-sync-copy-local]').addEventListener('click',async()=>{
      try{
        const title=state?.teamCopy?"workbench.settings-sync.copy-to-team":"workbench.settings-sync.copy-local-projects";
        const {projects}=await request('/copy/projects'),body=node('div','');
        if(!root.isConnected)return;
        if(!projects.length){body.append(node('p','settings-muted',readText(state?.teamCopy?'workbench.settings-sync.team-copy-empty':'workbench.settings-sync.copy-local-empty')));sheet(title,body,[]);return;}
        for(const p of projects){const l=node('label','mw-check-row'),c=node('input','mw-check');c.type='checkbox';c.value=p.project_id;l.append(c,node('span','',p.display_name));body.append(l);}
        sheet(title,body,[["workbench.settings-sync.copy-preview",async()=>{
          const ids=[...body.querySelectorAll('input:checked')].map(el=>el.value),res=await request('/copy/preview',{projectIds:ids},'POST'),op=crypto.randomUUID();
          const pBody=node('div','');
          pBody.append(node('p','',readText("workbench.settings-sync.copy-summary",{projects:quantity(res.projects.length),bytes:quantity(res.estimatedBytes)})));
          for(const project of res.projects){
            pBody.append(node('h3','',project.display_name));
            for(const item of project.content)pBody.append(node('p','settings-muted',readText("workbench.settings-sync.copy-owner",{
              title:item.title,count:quantity(item.objectCount),bytes:quantity(item.savedBytes+item.attachmentBytes),attachments:quantity(item.attachmentBytes)
            })));
          }
          pBody.append(node('p','settings-muted',res.quota?readText("workbench.settings-sync.copy-quota",{bytes:quantity(res.quota.availableBytes)}):readText("workbench.settings-sync.copy-offline")));
          if(!state?.teamCopy && res.quota?.exceedsAvailable)pBody.append(node('p','',readText("workbench.settings-sync.copy-low")));
          copyNotes(pBody,res);
          if(state?.teamCopy && res.unsupportedPlugins.length){pBody.append(node('p','settings-form-error',readText('workbench.settings-sync.team-copy-unsupported')));sheet(title,pBody,[]);return;}
          if(res.missingOwners.length){
            pBody.append(node('p','settings-form-error',readText(state?.teamCopy?'workbench.settings-sync.team-copy-install':'workbench.settings-sync.copy-install')));
            for(const name of res.missingOwners)pBody.append(node('p','settings-muted',name));
            sheet(title,pBody,[]);
            return;
          }
          if(state?.teamCopy && res.quota?.exceedsAvailable){pBody.append(node('p','settings-form-error',readText('workbench.settings-sync.team-copy-full')));sheet(title,pBody,[]);return;}
          if(res.preview.blockers.length){
            pBody.append(node('p','settings-form-error',readText("workbench.settings-sync.copy-blocked",{count:quantity(res.preview.blockers.length)})));
            sheet(title,pBody,[]);
            return;
          }
          sheet(title,pBody,[["workbench.settings-sync.copy-confirm",async()=>{
            const receipt=await request('/copy/execute',{projectIds:ids,fingerprint:res.preview.fingerprint,operationId:op},'POST');
            const result=node('div','');
            result.append(node('p','',readText(state?.teamCopy?'workbench.settings-sync.team-copy-ready':'workbench.settings-sync.copy-ready')));
            copyNotes(result,receipt);
            sheet(title,result,[]);
            await load();
          }]]);
        }]]);
      }catch(failure){error.hidden=false;error.textContent=failure.message;}
    });
    retry.addEventListener('click',()=>retryAction?.());load();
    globalThis.molisWorkObserveSync({
      connected:()=>root.isConnected,active:()=>!!state?.available,
      refresh:async()=>{
        if(!root.getClientRects().length)return;
        if(manualRun){
          const generation=readGeneration;
          try{
            const value=await request('?view=indicator');
            if(root.isConnected&&manualRun&&generation===readGeneration&&value.running)status.textContent=runningText(value);
          }catch{ /* The manual request reports its own outcome. */ }
        }else if(!busy&&!dirty&&(!state||retry.hidden||retryAction===load))void load();
      },
    });
  };
  bind(document);document.addEventListener('molis-work:settings-embed',event=>bind(event.detail?.root||document));
})();`;
