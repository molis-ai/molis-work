import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

/**
 * The reader of the project's folders (design A「就地预览」, specs/batch-06-shared-tools/materials-ui-contract §4), in the side
 * panel and in the main area:
 * a file listed by the platform's materials service opens in place with what the person can take from it. Drag a passage and
 * 「引用选区」 fixes exactly that text, or the same button lists the passages to choose with the arrow keys and Enter; 「固定快照」
 * fixes the whole file as it is now, from a menu that can also hand it to Diff as the version before or after (`ports`); 「加入任务」 puts the quote, the snapshot or the file as it is into the task's input. A file
 * longer than one read comes in windows, and 「继续读取」 reads the next. Reading is read-only: nothing is fixed until the person
 * asks, and each fix is read again by the service, which refuses a file that changed since it was shown.
 *
 * The factory takes its place's helpers and the attribute its controls are named by (`renderMaterialsTools`); `open` answers false for
 * a file it does not read, which the place then shows as before. A place that collects what is taken (the materials picker) passes
 * `take`, which gets `{ ref, title, hint }`; without it 「加入任务」 opens the Assistant with it. Without `ports`, 「固定快照」 fixes at once.
 */
export function renderMaterialsTools(name: "side-materials" | "stage-materials"): string {
  return `<div class="side-materials-tools" data-${name}-tools role="toolbar" aria-label="${uiText("workbench.picker.use-material")}" hidden>
          <button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-${name}="quote">${uiText("workbench.picker.quote-selection")}</button>
          <button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-${name}="pin" aria-haspopup="menu" aria-expanded="false">${uiText("workbench.picker.pin-snapshot")}</button>
          <span class="side-materials-held" data-${name}-held hidden></span>
          <button class="mw-btn mw-btn--secondary mw-btn--sm side-materials-add" type="button" data-${name}="add">${uiText("workbench.materials-reader.add-task")}</button>
          <p class="side-materials-problem" data-${name}-problem role="status" hidden></p>
        </div>`;
}

export const MATERIALS_READER_CLIENT_SCRIPT = String.raw`const materialsReader=({name,esc,body,tools,held,problem,post,renderFile,take,ports})=>{
    let state=null;
    const readText=globalThis.t.text;
    // Each place names its own controls (the side panel's, the main area's), so two readers on one page never answer each other.
    const sel=(value)=>value==null?'[data-'+name+']':'[data-'+name+'="'+value+'"]';
    // What went wrong with the last thing asked, on its own line: the toolbar keeps its buttons.
    const say=(error)=>{problem.hidden=!error;problem.replaceChildren();if(error)molisWorkRequest.show(problem,error);};
    const lineOf=(text,at)=>text.slice(0,at).split('\n').length;
    // Where a quote is in the file, in the words the person reads: lines when the whole file is here, else how long it is.
    const labelOf=(start,end)=>{
      if(state.whole){const a=lineOf(state.text,start),b=lineOf(state.text,Math.max(start,end-1));return a===b?readText("workbench.env.line",{n:a}):readText("workbench.materials-reader.lines-b",{a,b});}
      return readText("workbench.materials-reader.excerpt",{n:end-start});
    };
    const paintHeld=()=>{
      const item=state?.quote||state?.pinned;
      held.hidden=!item;
      const drop=esc(readText("workbench.materials-reader.remove-item"));
      held.innerHTML=item?'<span>'+esc(item.label)+'</span><button class="side-files-tool" type="button" data-'+name+'="drop" aria-label="'+drop+'" title="'+drop+'">×</button>':'';
      const pin=tools.querySelector(sel('pin'));
      if(pin){pin.disabled=!state||!state.whole;pin.title=state&&!state.whole?readText("workbench.placement.long-pin"):'';}
    };
    // Each window is its own block, so a selection's place in the file is counted from where that block starts.
    const paintText=()=>{
      const markdown=state.whole&&/markdown/.test(state.media_type);
      if(markdown)renderFile({...state.file,truncated:false});
      else body.innerHTML=state.windows.map((part,index)=>'<pre class="side-materials-text" data-'+name+'-window="'+index+'">'+esc(part.text)+'</pre>').join('');
      if(state.next)body.insertAdjacentHTML('beforeend','<p class="side-materials-more"><button class="mw-btn mw-btn--secondary mw-btn--sm" type="button" data-'+name+'="next">'+esc(readText("workbench.materials-reader.read"))+'</button></p>');
    };
    const subjectParts=(id)=>{const at=id.indexOf(':');return at<1?null:{workspace_id:id.slice(0,at),path:id.slice(at+1).split('/')};};
    // A long file: its first window, read through the materials service as the person, without fixing or remembering anything.
    const readWindow=async(cursor,target=state)=>{
      if(!target)return null;
      const result=await post('/api/materials/read',{ref:{subject:target.subject,pin:{mode:'current',read_revision:target.revision||'size:0'}},mode:'text',...(cursor?{cursor}:{})});
      const part=result.window;
      return {text:result.text||'',start:part?.start||0,cursor:part?.cursor||null,next:part?.next_cursor||null,revision:result.read_revision};
    };
    const open=async({item,file,isCurrent})=>{
      const subject=item?.subject||file?.subject;
      const where=subject?.kind==='workspace_file'?subjectParts(subject.id):null;
      if(!where||file.encoding!=='utf8'||file.revision==='unreadable'){close();return false;}
      const target=state={subject,...where,title:file.title||item?.title||'',media_type:file.media_type,file,whole:true,text:file.data,revision:file.revision,windows:[{text:file.data,start:0,cursor:null}],next:null,quote:null,pinned:null};
      // What the panel showed in place of a long file is a sentence; the file itself is read on in windows.
      if(/^size:/.test(file.revision)){
        try{
          const first=await readWindow(null,target);if(!isCurrent()||state!==target)return true;
          Object.assign(target,{whole:!first.cursor,text:first.text,revision:first.revision,windows:[{text:first.text,start:first.start,cursor:first.cursor}],next:first.next});
        }catch{if(isCurrent()&&state===target)close();return false;}
      }
      tools.hidden=false;paintText();paintHeld();return true;
    };
    const unlist=()=>tools.querySelector('[data-'+name+'-passages]')?.remove();
    const close=()=>{state=null;say(null);tools.hidden=true;held.hidden=true;held.innerHTML='';unlist();};
    const next=async(button)=>{
      const target=state;if(!target?.next)return;button.disabled=true;
      try{
        const part=await readWindow(target.next,target);
        if(!part||state!==target)return;
        target.windows.push({text:part.text,start:part.start,cursor:part.cursor});target.next=part.next;paintText();
      }catch(error){if(state===target){button.disabled=false;say(error);}}
    };
    // The selection's exact place in the file: inside one window it is counted from that window's start; on a rendered page it is
    // the selected words found once in the file. Anything else is chosen from the passages instead.
    const selected=()=>{
      const selection=getSelection();if(!selection||selection.isCollapsed||!body.contains(selection.anchorNode))return null;
      const block=(node)=>(node.nodeType===1?node:node.parentElement)?.closest('[data-'+name+'-window]');
      const first=block(selection.anchorNode),last=block(selection.focusNode);
      if(first&&first===last){
        const part=state.windows[Number(first.getAttribute('data-'+name+'-window'))],range=selection.getRangeAt(0),count=(container,offset)=>{const r=document.createRange();r.setStart(first,0);r.setEnd(container,offset);return r.toString().length;};
        const a=count(range.startContainer,range.startOffset),b=count(range.endContainer,range.endOffset);
        return b>a?{start:part.start+a,end:part.start+b,cursor:part.cursor}:null;
      }
      if(first||last)return 'split';
      const words=selection.toString();if(!words.trim())return null;
      const at=state.text.indexOf(words);
      return at>=0&&state.text.indexOf(words,at+1)<0?{start:at,end:at+words.length,cursor:null}:null;
    };
    const passages=()=>{
      const list=[];
      for(const part of state.windows){const re=/[^\n]+(?:\n[^\n]+)*/g;let match;while((match=re.exec(part.text)))if(match[0].trim())list.push({start:part.start+match.index,end:part.start+match.index+match[0].length,cursor:part.cursor,text:match[0]});}
      return list;
    };
    const fix=async(range,button,port,target=state)=>{
      if(!target)return null;
      const input={workspace_id:target.workspace_id,path:target.path,...(range.cursor?{cursor:range.cursor}:{fingerprint:target.revision}),...(range.end!==undefined?{start:range.start,end:range.end}:{}),...(port?{port}:{})};
      button.disabled=true;
      try{const result=await post('/api/materials/capture',input);return state===target?result:null;}
      catch(error){if(state===target)say(error);return null;}
      finally{button.disabled=false;}
    };
    const quote=async(range,button)=>{
      const target=state;if(!target)return;
      const label=labelOf(range.start,range.end),fixed=await fix(range,button,undefined,target);
      if(fixed&&state===target){target.quote={ref:fixed.ref,label:readText("workbench.materials-reader.selection")+' · '+label,title:target.title+' · '+label};paintHeld();}
    };
    const choosePassage=(button)=>{
      unlist();
      const list=passages().slice(0,200);if(!list.length)return;
      const box=document.createElement('ul');box.className='side-materials-passages';box.setAttribute('role','listbox');box.setAttribute('aria-label',readText("workbench.materials-reader.choose"));box.setAttribute('data-'+name+'-passages','');box.tabIndex=0;
      list.forEach((item,index)=>{const row=document.createElement('li');row.setAttribute('role','option');row.id=name+'-passage-'+index;row.textContent=item.text.slice(0,120);row.dataset.index=String(index);box.append(row);});
      let at=0;const mark=()=>{box.querySelectorAll('[role=option]').forEach((row,index)=>row.setAttribute('aria-selected',String(index===at)));box.setAttribute('aria-activedescendant',name+'-passage-'+at);box.children[at]?.scrollIntoView({block:'nearest'});};
      const done=(item)=>{box.remove();button.focus();if(item)void quote(item,button);};
      box.addEventListener('keydown',event=>{
        if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();at=Math.max(0,Math.min(list.length-1,at+(event.key==='ArrowDown'?1:-1)));mark();}
        else if(event.key==='Enter'){event.preventDefault();done(list[at]);}
        else if(event.key==='Escape'){event.preventDefault();event.stopPropagation();done(null);}
      });
      box.addEventListener('click',event=>{const row=event.target.closest?.('[role=option]');if(row)done(list[Number(row.dataset.index)]);});
      tools.append(box);mark();box.focus();
    };
    const add=()=>{
      if(!state)return;
      const item=state.quote||state.pinned||{ref:{subject:state.subject,pin:{mode:'current',read_revision:state.revision}},title:state.title};
      // A quote's title already says where it is; a snapshot says so in its hint.
      if(take){take({ref:item.ref,title:item.title||state.title,hint:item.title&&item.title!==state.title?'':item.label||''});return;}
      document.dispatchEvent(new CustomEvent('molis:assistant-open',{detail:{source:{surface:'materials',title:readText("workbench.knowledge-entry.project-knowledge")},materials:[{title:item.title||state.title,ref:item.ref}]}}));
    };
    // A whole file fixed as it is now; handed to Diff as the version before or after when the person says so (one commit with the port).
    const pin=async(button,port)=>{
      const target=state;if(!target)return;
      const fixed=await fix({start:0},button,port,target);
      if(fixed&&state===target){target.pinned={ref:fixed.ref,label:port?readText("workbench.picker.pin-snapshot")+' · '+readText(port==='before'?'workbench.materials-reader.before':'workbench.materials-reader.after'):readText("workbench.picker.pin-snapshot"),title:target.title};target.quote=null;paintHeld();}
    };
    let menu=null;
    const pinMenu=(button)=>{
      if(!menu){
        menu=document.createElement('div');menu.className='mw-menu mw-menu--context side-materials-menu';menu.setAttribute('popover','auto');menu.setAttribute('role','menu');menu.setAttribute('aria-label',readText("workbench.picker.pin-snapshot"));menu.setAttribute('data-'+name+'-menu','');
        for(const [port,label] of [['',readText('workbench.materials-reader.pin-one')],['before',readText('workbench.materials-reader.as-before')],['after',readText('workbench.materials-reader.as-after')]]){const item=document.createElement('button');item.type='button';item.className='mw-menu__item';item.setAttribute('role','menuitem');item.dataset.port=port;item.textContent=label;menu.append(item);}
        menu.addEventListener('click',event=>{const item=event.target?.closest?.('[role=menuitem]');if(!item)return;menu.hidePopover();button.focus();void pin(button,item.dataset.port||undefined);});
        menu.addEventListener('keydown',event=>{
          const items=[...menu.querySelectorAll('[role=menuitem]')],at=items.indexOf(document.activeElement);
          if(event.key==='ArrowDown'||event.key==='ArrowUp'){event.preventDefault();items[(at+(event.key==='ArrowDown'?1:items.length-1))%items.length]?.focus();}
          else if(event.key==='Escape'){event.preventDefault();event.stopPropagation();menu.hidePopover();button.focus();}
        });
        menu.addEventListener('toggle',event=>button.setAttribute('aria-expanded',String(event.newState==='open')));
        document.body.append(menu);
      }
      menu.showPopover();
      const box=button.getBoundingClientRect();
      menu.style.left=Math.max(8,Math.min(box.left,innerWidth-menu.offsetWidth-8))+'px';menu.style.top=Math.round(box.bottom+4)+'px';
      menu.querySelector('[role=menuitem]')?.focus();
    };
    const act=async(action,button)=>{
      if(!state)return;
      say(null);
      if(action==='next'){await next(button);return;}
      if(action==='drop'){state.quote=null;state.pinned=null;paintHeld();return;}
      if(action==='quote'){const range=selected();if(range==='split'){say(new Error(readText("workbench.materials-reader.split-selection")));return;}if(range)await quote(range,button);else choosePassage(button);return;}
      if(action==='pin'){if(ports)pinMenu(button);else await pin(button);return;}
      if(action==='add')add();
    };
    // Pressing 引用选区 must not move focus off the text: where the text sits in a focused box (the picker), that clears the selection.
    tools.addEventListener('mousedown',event=>{if(event.target?.closest?.(sel('quote')))event.preventDefault();});
    for(const container of [tools,held,body])container.addEventListener('click',event=>{const button=event.target?.closest?.(sel());if(button)void act(button.getAttribute('data-'+name),button);});
    const dispose=()=>{
      if(menu){
        try{menu.hidePopover();}catch{/* Popover may already be closed or detached. */}
        menu.remove();
        menu=null;
      }
      close();
    };
    return {open,close:()=>{menu?.hidePopover?.();close();},dispose,say};
  };`.replace(/^[ \t]*\/\/.*\n/gm, "").replace(/^[ \t]+/gm, "");
