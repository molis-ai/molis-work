/** Runs in the existing settings binding; it adds no global or independent page. */
export const SYNC_CLOUD_HISTORY_SCRIPT=String.raw`
    const historyList=(title,read,row)=>{
      const spaceId=state?.policy?.spaceId,body=node('div',''),problem=node('p','settings-form-error'),loading=node('p','settings-muted mw-loading',readText("workbench.settings-sync-history.loading")),dialog=sheet(title,body,[]);problem.setAttribute('role','alert');problem.dataset.syncHistoryProblem='';problem.hidden=true;body.append(problem,loading);
      let cursor,pending=false,count=0,more;
      const load=async()=>{
        if(pending)return;pending=true;problem.hidden=true;loading.hidden=false;if(more)more.disabled=true;
        try{const page=await read(cursor);if(!dialog.isConnected||state?.policy?.spaceId!==spaceId)return;
          more?.remove();for(const item of page.items){const entry=row(item,dialog);entry.style.cssText='display:grid;grid-template-columns:minmax(0,1fr) auto';body.append(entry);count++;}
          if(!count)body.append(node('p','settings-muted',readText("workbench.settings-sync-history.no-retained-versions")));
          if(page.more){cursor=page.next;more=button("workbench.settings-sync-history.load-more",load);body.append(more);}else more=null;
        }catch(failure){if(dialog.isConnected){problem.textContent=failure.message;problem.hidden=false;if(!more){more=button("common.control.retry",load);body.append(more);}}}
        finally{pending=false;loading.hidden=true;if(more)more.disabled=false;}
      };
      void load();return dialog;
    };
    const historyKey=(key,title)=>{
      const detail=node('details','settings-data-disclosure');
      detail.style.minWidth='0';
      const summary=node('summary','',title||readText("workbench.settings-sync.object-id",{id:Array.from(key).slice(-8).join('')}));
      summary.style.cssText='overflow-wrap:anywhere;white-space:normal';
      const id=node('code','',key);id.style.overflowWrap='anywhere';
      detail.append(summary,id);return detail;
    };
    const cloudHistory=(collection)=>{
      const ns=namespace(collection.selection),spaceId=state?.policy?.spaceId,query='?namespace='+encodeURIComponent(ns);
      const keys=historyList("workbench.settings-sync-history.cloud-history",after=>request('/history/keys'+query+(after===undefined?'':'&after='+encodeURIComponent(after))),item=>{
        const entry=node('div','sync-row');entry.append(historyKey(item.key,item.title),button("workbench.settings-sync-history.view-versions",()=>{
          const versions=historyList("workbench.settings-sync-history.cloud-history",before=>request('/history'+query+'&key='+encodeURIComponent(item.key)+(before===undefined?'':'&before='+before)),version=>{
            const row=node('div','sync-row'),label=readText(version.current?"workbench.settings-sync-history.current-version-at":"workbench.settings-sync-history.version-at",{revision:version.revision,date:{kind:"date",at:version.createdAt,style:"datetime-with-seconds"}});
            row.append(node('span','',label),button("workbench.settings-sync-history.details",async()=>{
              try{
              const view=await request('/history/version'+query+'&key='+encodeURIComponent(item.key)+'&revision='+version.revision);
              if(!versions.isConnected||state?.policy?.spaceId!==spaceId)return;
              const body=comparison({local:view.local,remote:view.value,revision:view.revision,history:true},collection);
              body.prepend(historyKey(view.key,view.title||item.title||view.value?.title));
              const value={namespace:ns,key:view.key,sourceRevision:view.revision,revision:view.currentRevision},operationId=crypto.randomUUID();
              const close=()=>{versions.close();keys.close();requestAnimationFrame(()=>{if(root.isConnected&&!document.querySelector('[data-sync-dialog][open]'))root.querySelector('[data-sync-run]')?.focus();});};
              const actions=view.revision===view.currentRevision?[]:[["workbench.settings-sync-history.restore-current",async()=>{await act(()=>request('/history/restore',{...value,operationId},'POST'),false,true);close();}]];
              if(view.permanentCleanup===true&&actions.length)actions.push(["workbench.settings-sync.permanent-cleanup",()=>confirmPermanent(async()=>{
                await act(()=>request('/history/purge',{...value,confirm:true},'POST'),false,true);
                close();
              })]);
              else if(view.permanentCleanup!==true)body.append(node('p','settings-muted',readText("workbench.settings-sync-history.permanent-cleanup-not-available-yet-retained-content-still")));
              const preview=sheet("workbench.settings-sync-history.cloud-history",body,actions);if(actions.length)preview.querySelector('footer button').classList.replace('mw-btn--secondary','mw-btn--primary');
              }catch(failure){if(versions.isConnected){const problem=versions.querySelector('[data-sync-history-problem]');problem.hidden=false;problem.textContent=failure.message;}}
            }));return row;
          });
        }));return entry;
      });
    };
`;
