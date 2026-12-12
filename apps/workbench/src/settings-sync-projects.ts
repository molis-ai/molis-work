/**
 * Uses the same settings lifetime and request gate. Moving a project to the trash and restoring it are one click each,
 * with no confirmation sheet: after either, the row offers the opposite button, which is the undo (D-16).
 */
export const SYNC_PROJECT_RECYCLE_SCRIPT=String.raw`
    root.querySelector('[data-sync-projects]').addEventListener('click',async()=>{
      try{
        const response=await request('/recycle',undefined,'GET','/api/settings/projects'),spaceId=state?.policy?.spaceId,body=node('div','');
        if(!root.isConnected)return;
        if(!response.items.length)body.append(node('p','settings-muted',readText("workbench.settings-sync-projects.no-projects")));
        const renderRow=(row,item)=>{
          const action=item.recycled?"workbench.settings-sync-projects.restore-project":"workbench.settings-sync-projects.move-trash",operationId=crypto.randomUUID(),problem=node('p','settings-form-error');
          problem.setAttribute('role','alert');problem.hidden=true;
          row.replaceChildren(node('h3','',item.display_name),node('p','settings-muted',readText(item.recycled?"workbench.settings-sync-projects.recycled":"workbench.settings-sync-projects.ok")),
            node('p','settings-muted',readText(item.recycled?"workbench.settings-sync-projects.restoring-does-not-start-tasks-terminals":"workbench.settings-sync-projects.project-content-retained-deletion-will-propagate-after-synchroni")),
            button(action,async()=>{
              problem.hidden=true;
              try{
                if(state?.policy?.spaceId!==spaceId)throw new Error(readText("workbench.settings-sync-projects.synchronization-state-changed"));
                // A retry after a failure reuses this row's operation id, so the Host answers it from its receipt.
                const next=await request('/'+encodeURIComponent(item.project_id)+'/recycle',{recycled:!item.recycled,operation_id:operationId},'POST','/api/settings/projects');
                if(row.isConnected)renderRow(row,next);root.querySelector('[data-sync-reload]')?.click();
              }catch(failure){problem.textContent=failure.message;problem.hidden=false;}
            }),problem);
          const change=row.querySelector("button");change.disabled=item.canChange===false;if(change.disabled)change.title=readText("common.error.team-policy-denied");
        };
        for(const item of response.items){const row=node('section','settings-section');renderRow(row,item);body.append(row);}
        sheet("workbench.settings-sync-projects.project-recycle-bin",body,[]);
      }catch(failure){error.hidden=false;error.textContent=failure.message;}
    });
`;
