import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import { createImeGuard } from "@molis-ai/molis-work-plugin-sdk/browser";

/** One card's answer in a round's deck (105-1b scheme D), as the page holds it; `null` is not chosen. */
export interface AgentReviewDeckPick {
  readonly review_id: string;
  readonly version: string;
  readonly choice: "approve" | "always" | "files" | "skip" | "note" | "fix" | "later" | null;
  /** The person's words for `note`, or the check's errors for `fix`; sent whole, only trimmed at the ends (decision 91). */
  readonly note?: string;
  /** The folder picked on a card that asks for one; sent with a yes. */
  readonly folder?: string;
}

/**
 * What one submission of a round's deck sends to `agent.reviews.decide`. Only the cards the person answered: an unchosen card and one
 * set to 「稍后处理」 stay pending and are never sent. `batch`: the deck's answers go together as one `items` submission, which the Host saves
 * in one transaction and delivers one by one; a lasting allow rides in its item as `remember: "permanent"`. Without `batch` (one card,
 * or a Host route with no batch door) every answer is its own decision. Serialized into the page program below, so it may use nothing from this module.
 */
export function agentReviewDeckDecisions(picks: readonly AgentReviewDeckPick[], batch: boolean) {
  const answered = picks.flatMap(pick => {
    if (!pick.choice || pick.choice === "later") return [];
    const note = pick.choice === "note" || pick.choice === "fix" ? (pick.note ?? "").trim() : "";
    const decision: "approve" | "reject" = pick.choice === "approve" || pick.choice === "always" || pick.choice === "files" ? "approve" : "reject";
    return [{ review_id: pick.review_id, version: pick.version, decision, ...(note ? { note } : {}), ...(pick.choice === "always" ? { remember: "permanent" as const } : pick.choice === "files" ? { remember: "files" as const } : {}), ...(decision === "approve" && pick.folder ? { folder: pick.folder } : {}) }];
  });
  // A round's choices, lasting allows included, go in one submission and are saved together; a lone card goes by itself.
  return { items: batch ? answered : [], singles: batch ? [] : answered };
}

/** Host-owned review actions. Plugins receive a rendering hook, never a decision capability. */
export const AGENT_REVIEW_CLIENT_FACTORY_SCRIPT = `(host) => {
  const mounts=new WeakMap(), busy=new Set(), recoveryDrafts=new Map(), feedbackDrafts=new Map();
  const feedbackKey=id=>'molis-review-feedback:'+host.route('/api/agent/reviews')+':'+id;
  const readFeedback=id=>{try{return sessionStorage.getItem(feedbackKey(id)) ?? feedbackDrafts.get(id) ?? '';}catch{return feedbackDrafts.get(id) ?? '';}};
  const saveFeedback=(id,text)=>{feedbackDrafts.set(id,text);try{if(text)sessionStorage.setItem(feedbackKey(id),text);else sessionStorage.removeItem(feedbackKey(id));}catch{/* Ignore sessionStorage write failure for review feedback draft. */}};
  // 105-1b scheme D: a round's cards, one at a time (agent-review-surface.ts draws every card; this lays the person's state back on).
  // Each card's answer is kept by review and version (in sessionStorage too, like the note draft); the page, the fold, the open details,
  // what came back from a submission and the deck's last outcome are kept per round. A refresh that redraws the deck loses none of them.
  const deckDecisions=(${agentReviewDeckDecisions.toString()});
  const makeImeTail=(${createImeGuard.toString()});
  const deckT=(key,values)=>globalThis.t.text(key,values);
  // Only new words are written: over a plugin's page, words that change restart the time a card has to stand still (S-47), and a list is read again all the while.
  const write=(node,words)=>{if(node && node.textContent!==words)node.textContent=words;};
  const saidErrors=new WeakMap();
  const MOD=/Mac|iPhone|iPad/.test(navigator.platform)?'⌘':'Ctrl';
  const choices=new Map(),deckPages=new Map(),deckFolded=new Set(),deckOpen=new Set(),deckReturned=new Map(),deckStatus=new Map(),deckBusy=new Set();
  const choiceKey=id=>'molis-review-choice:'+host.route('/api/agent/reviews')+':'+id;
  const readDraft=key=>{if(choices.has(key))return choices.get(key);let value=null;try{value=JSON.parse(sessionStorage.getItem(key)||'null');}catch{value=null;}choices.set(key,value);return value;};
  const saveDraft=(key,value)=>{choices.set(key,value);try{if(value)sessionStorage.setItem(key,JSON.stringify(value));else sessionStorage.removeItem(key);}catch{/* The draft stays for this page only. */}};
  const readChoice=id=>readDraft(choiceKey(id)),saveChoice=(id,value)=>saveDraft(choiceKey(id),value);
  // Retain only the opaque submission id, scoped to the page route and the exact proposal version.
  const submissionKey=item=>'molis-review-submission:'+JSON.stringify([host.route('/api/agent/reviews'),item.review_id,item.version]);
  const pendingKey=item=>readDraft(submissionKey(item));
  const deckCards=deck=>[...deck.querySelectorAll('[data-deck-card]')];
  const cardId=card=>card.dataset.agentReviewItem;
  const cardChoice=card=>{
    const saved=readChoice(cardId(card));
    if(!saved || saved.version!==card.dataset.agentReviewVersion)return null;
    // A restored draft and answer must still agree before the summary can submit them.
    return saved.choice==='later' || (saved.choice==='note')===Boolean(noteOf(card).trim())?saved.choice:null;
  };
  const noteOf=card=>card.querySelector('[data-deck-other]')?.value || '';
  const folderKey=id=>'molis-review-folder:'+host.route('/api/agent/reviews')+':'+id;
  const folderOf=card=>card.querySelector('[data-deck-folder]')?.value;
  const labelOf=card=>card.querySelector('.agent-review-card__q')?.textContent.replace(/\\s+/g,' ').trim() || '';
  const STATE_WORD={approve:()=>deckT("workbench.agent-review.deck-state-approve"),always:()=>deckT("workbench.agent-review.deck-state-always"),files:()=>deckT("workbench.agent-review.deck-state-files"),skip:()=>deckT("workbench.agent-review.deck-state-skip"),
    note:()=>deckT("workbench.agent-review.deck-state-note"),fix:()=>deckT("workbench.agent-review.checks-fix-first"),later:()=>deckT("workbench.agent-review.deck-state-later")};
  const RING={approve:'done',always:'done',files:'done',skip:'cancelled',note:'cancelled',fix:'cancelled',later:'paused'};
  const cardState=card=>busy.has(cardId(card))?'saving':cardChoice(card)||(deckReturned.has(cardId(card))?'changed':null);
  const stateWord=card=>{const state=cardState(card);return state==='saving'?deckT("workbench.agent-review.deck-state-saving"):state==='changed'?deckT("workbench.agent-review.deck-state-changed"):state?STATE_WORD[state]():deckT("workbench.agent-review.deck-state-none");};
  const setRing=(deck,holder,card)=>{
    const state=cardState(card),name=state==='saving'?'saving':state==='changed'?'approval':state?RING[state]:'idle';
    if(!holder || holder.querySelector(':scope > [data-mw-state]')?.getAttribute('data-mw-state')===name)return;
    const ring=deck.querySelector('template[data-deck-rings]')?.content.querySelector('[data-mw-state="'+name+'"]');if(ring)holder.replaceChildren(ring.cloneNode(true));
  };
  // Why the Host handed a card back: the queue's own words (returnedChoice in horizontal/agent-host/src/reviews.ts), else the general one.
  const REASON_WORD={"common.error.conflict":()=>deckT("common.error.conflict"),"common.error.unavailable":()=>deckT("common.error.unavailable"),
    "workbench.agent-review.authority-ended":()=>deckT("workbench.agent-review.authority-ended"),"workbench.agent-review.cannot-decide":()=>deckT("workbench.agent-review.cannot-decide"),
    "workbench.agent-review.change-unavailable":()=>deckT("workbench.agent-review.change-unavailable"),"workbench.agent-review.decision-saving":()=>deckT("workbench.agent-review.decision-saving"),
    "workbench.agent-review.no-owner":()=>deckT("workbench.agent-review.no-owner"),"workbench.agent-review.no-waiter":()=>deckT("workbench.agent-review.no-waiter"),
    "workbench.agent-review.owner-unreadable":()=>deckT("workbench.agent-review.owner-unreadable"),"workbench.agent-review.review-missing":()=>deckT("workbench.agent-review.review-missing"),
    "workbench.agent-review.unreadable":()=>deckT("workbench.agent-review.unreadable")};
  const reasonText=reason=>{
    if(typeof reason==='string' && reason)return reason;
    if(reason && typeof reason.literal==='string')return reason.literal;
    const word=reason && typeof reason.key==='string' && Object.hasOwn(REASON_WORD,reason.key)?REASON_WORD[reason.key]:null;
    return word?word():deckT("workbench.agent-review.cannot-decide");
  };
  /** The card on screen: the page asked for, else the first card nobody has answered, else the first. */
  const pageOf=deck=>{
    const cards=deckCards(deck),run=deck.dataset.agentReviewDeck;let page=deckPages.get(run);
    if(page==='summary' && cards.length>1)return page;
    if(!cards.some(card=>cardId(card)===page))page=(cards.find(card=>!cardChoice(card))||cards[0])?.dataset.agentReviewItem;
    deckPages.set(run,page);return page;
  };
  const hydrateDeck=deck=>{
    const run=deck.dataset.agentReviewDeck,cards=deckCards(deck),many=cards.length>1,ids=cards.map(cardId),submitting=deckBusy.has(run);
    // An answer given to another version of the card is not carried over: the card says it changed and asks again.
    for(const card of cards){const id=cardId(card),saved=readChoice(id);if(saved && saved.version!==card.dataset.agentReviewVersion){saveChoice(id,null);if(!deckReturned.has(id))deckReturned.set(id,{version:saved.version,label:'',changed:true});}}
    const page=pageOf(deck),folded=deckFolded.has(run),chosen=cards.filter(cardChoice).length,allChosen=cards.every(card=>cardChoice(card));
    deck.setAttribute('aria-busy',String(submitting));
    const chosenNote=deck.querySelector('[data-deck-chosen]');if(chosenNote){chosenNote.hidden=!chosen;write(chosenNote,deckT("workbench.agent-review.deck-chosen",{n:chosen}));}
    const fold=deck.querySelector('[data-deck-fold]');
    if(fold){const label=deckT(folded?"workbench.agent-review.deck-expand":"workbench.agent-review.deck-collapse");fold.setAttribute('aria-expanded',String(!folded));fold.setAttribute('aria-label',label);fold.title=label;write(fold.querySelector('.mw-sr-only'),label);}
    const body=deck.querySelector('[data-deck-body]');if(body)body.hidden=folded;
    const checking=cards.some(card=>cardChoice(card) && cardChoice(card)!=='later' && pendingKey({review_id:cardId(card),version:card.dataset.agentReviewVersion}));
    const status=deck.querySelector('[data-deck-status]'),said=deckStatus.get(run) || (checking?{text:deckT("common.error.outcome-unknown"),alert:true}:null);
    if(status){status.hidden=!said;status.setAttribute('role',said?.alert?'alert':'status');status.toggleAttribute('data-follow-head',Boolean(said?.alert));if(said?.error && typeof molisWorkRequest?.show==='function'){if(saidErrors.get(status)!==said.error){molisWorkRequest.show(status,said.error);saidErrors.set(status,said.error);}}else{saidErrors.delete(status);write(status,said?.text || '');}}
    const sheet=deck.querySelector('[data-deck-sheet]'),summary=deck.querySelector('[data-deck-summary]');
    if(sheet)sheet.hidden=page==='summary';if(summary)summary.hidden=page!=='summary';
    for(const card of cards){
      const id=cardId(card),choice=cardChoice(card),fallback=card.dataset.deckDefault,blocked=submitting||busy.has(id);
      card.hidden=page!==id;card.setAttribute('aria-busy',String(busy.has(id)));
      card.querySelectorAll('.agent-review-op').forEach(button=>{button.setAttribute('aria-pressed',String(choice===button.dataset.deckChoice));button.classList.toggle('is-default',!choice && button.dataset.deckChoice===fallback);button.disabled=blocked || Boolean(noteOf(card).trim());});
      const other=card.querySelector('[data-deck-other]'),send=card.querySelector('[data-deck-choice=note]');
      if(other){other.disabled=blocked;other.closest('.agent-review-other')?.classList.toggle('is-on',choice==='note');}
      if(send)send.disabled=blocked || !other?.value.trim();
      const folder=card.querySelector('[data-deck-folder]'),picked=folder && readDraft(folderKey(id));
      if(folder){folder.disabled=blocked;if(picked && [...folder.options].some(item=>item.value===picked))folder.value=picked;}
      const now=card.querySelector('[data-deck-current]');
      if(now){now.hidden=!choice && !busy.has(id);write(now,busy.has(id)?deckT("workbench.agent-review.deck-state-saving"):choice?deckT("workbench.agent-review.deck-current",{choice:STATE_WORD[choice]()}):'');}
      const back=deckReturned.get(id),returned=card.querySelector('[data-deck-returned]');
      if(returned){
        returned.hidden=!back;
        if(back){
          const changed=back.changed || back.code==='agent.review_version_changed' || back.version!==card.dataset.agentReviewVersion,label=labelOf(card);
          write(returned.querySelector('[data-deck-returned-text]'),changed?deckT("workbench.agent-review.deck-returned-changed"):deckT("workbench.agent-review.deck-returned-other",{reason:back.reason}));
          const diff=returned.querySelector('[data-deck-returned-diff]');diff.hidden=!changed || !back.label || back.label===label;
          write(returned.querySelector('[data-deck-was]'),back.label);write(returned.querySelector('[data-deck-now]'),label);
        }
      }
      const more=card.querySelector('[data-deck-more]'),open=deckOpen.has(id);
      if(more){more.setAttribute('aria-expanded',String(open));const region=card.querySelector('[data-deck-more-body]');if(region)region.hidden=!open;}
    }
    const shown=cards.find(card=>cardId(card)===page);
    const later=sheet?.querySelector('[data-deck-choice=later]');
    if(later){later.setAttribute('aria-pressed',String(Boolean(shown) && cardChoice(shown)==='later'));later.disabled=submitting || !shown || busy.has(page);}
    if(many && sheet){
      const at=ids.indexOf(page),n=deck.querySelector('[data-deck-n]');write(n,deckT("workbench.agent-review.deck-page",{i:at+1,n:ids.length}));
      const prev=deck.querySelector('[data-deck-page=prev]'),next=deck.querySelector('[data-deck-page=next]');
      if(prev)prev.disabled=submitting || at<=0;if(next)next.disabled=submitting || at===ids.length-1 && !allChosen;
      cards.forEach((card,index)=>{
        const mark=[...deck.querySelectorAll('.agent-review-pager__mark')].find(item=>item.dataset.deckGoto===cardId(card));if(!mark)return;
        setRing(deck,mark,card);const label=deckT("workbench.agent-review.deck-pip",{i:index+1,state:stateWord(card)});mark.setAttribute('aria-label',label);mark.title=label;mark.disabled=submitting;
        if(cardId(card)===page)mark.setAttribute('aria-current','step');else mark.removeAttribute('aria-current');
      });
    }
    if(summary){
      let approve=0,skip=0,later=0,deletes=false;
      for(const card of cards){
        const choice=cardChoice(card),row=[...summary.querySelectorAll('.agent-review-sum__row')].find(item=>item.dataset.deckGoto===cardId(card));if(!row)continue;
        setRing(deck,row.querySelector('[data-deck-sum-ring]'),card);
        const word=row.querySelector('[data-deck-sum-choice]'),danger=choice==='approve' && card.hasAttribute('data-deck-deletes');
        write(word,stateWord(card));if(danger)word.dataset.tone='danger';else delete word.dataset.tone;
        const note=row.querySelector('[data-deck-sum-note]'),said=choice==='note'?noteOf(card).trim():'';note.hidden=!said;write(note,said?deckT("workbench.agent-review.deck-quote",{text:said}):'');
        row.disabled=submitting;
        if(choice==='approve' || choice==='always' || choice==='files')approve++;else if(choice==='skip' || choice==='note' || choice==='fix')skip++;else if(choice==='later')later++;
        if(danger)deletes=true;
      }
      const count=approve+skip,line=summary.querySelector('[data-deck-line]');
      if(line){
        const words=submitting?deckT("workbench.agent-review.deck-saving",{n:cards.filter(card=>busy.has(cardId(card))).length}):!count?deckT("workbench.agent-review.deck-sum-none")
          :[approve?deckT("workbench.agent-review.deck-sum-approve",{n:approve}):'',skip?deckT("workbench.agent-review.deck-sum-skip",{n:skip}):'',later?deckT("workbench.agent-review.deck-sum-later",{n:later}):''].filter(Boolean).join(' · ');
        const warning=!submitting && count && deletes?' · '+deckT("workbench.agent-review.deck-sum-delete"):'';
        if(line.textContent!==words+warning){line.textContent=words;if(warning){const mark=document.createElement('span');mark.dataset.tone='danger';mark.textContent=warning;line.append(mark);}}
      }
      const submit=summary.querySelector('[data-deck-submit]');
      if(submit){
        if(!submit.hasAttribute('aria-busy'))submit.disabled=submitting || !count;
        write(submit.querySelector('[data-slot=button-label]'),checking?deckT("workbench.agent-review.deck-check-submission"):deckT("workbench.agent-review.deck-submit",{n:count}));
        write(submit.querySelector('.mw-btn__key'),MOD+'↵');
      }
      const back=summary.querySelector('[data-deck-page=back]');if(back)back.disabled=submitting;
    }
  };
  /** A page turn: the card or the summary comes in once from the side it came from (never on a redraw). */
  const showPage=(deck,page,direction,focus)=>{
    deckPages.set(deck.dataset.agentReviewDeck,page);hydrateDeck(deck);
    const shown=page==='summary'?deck.querySelector('[data-deck-summary]'):deckCards(deck).find(card=>cardId(card)===page);
    if(shown && direction){shown.classList.remove('is-turning-next','is-turning-back');void shown.offsetWidth;shown.classList.add('is-turning-'+direction);shown.addEventListener('animationend',()=>shown.classList.remove('is-turning-'+direction),{once:true});}
    const target=shown && focus?focus(shown):null;
    if(target){if(!target.matches('button,input,textarea,select,summary,[tabindex]'))target.tabIndex=-1;target.focus({preventScroll:true});}
  };
  const deckIndex=(deck,page)=>{const cards=deckCards(deck);return page==='summary'?cards.length:cards.findIndex(card=>cardId(card)===page);};
  /** The keyboard was in the deck (or nowhere, after the answered card went away): the next thing to answer takes it. */
  const keyboardIn=deck=>!document.activeElement || document.activeElement===document.body || deck.contains(document.activeElement);
  /** After an answer: the next card nobody has answered, after this one and then from the top; with none left, the summary. */
  const advance=(deck,card)=>{
    const cards=deckCards(deck),at=cards.indexOf(card),next=[...cards.slice(at+1),...cards.slice(0,at+1)].find(other=>!cardChoice(other));
    const page=next?cardId(next):'summary',from=deckIndex(deck,pageOf(deck)),to=deckIndex(deck,page),take=keyboardIn(deck);
    showPage(deck,page,to>from?'next':to<from?'back':null,take?shown=>page==='summary'?shown.querySelector('[data-deck-submit]:not([disabled])')||shown:shown.querySelector('.agent-review-op.is-default:not([disabled])')||shown:null);
  };
  const turn=(deck,delta)=>{
    const cards=deckCards(deck),at=deckIndex(deck,pageOf(deck)),to=at+delta;
    if(cards.length<2 || to<0 || to>cards.length || to===cards.length && !cards.every(card=>cardChoice(card)))return;
    const page=to===cards.length?'summary':cardId(cards[to]);
    showPage(deck,page,delta>0?'next':'back',shown=>page==='summary'?shown.querySelector('[data-deck-submit]:not([disabled])')||shown:shown);
  };
  const gotoCard=(deck,id)=>{
    const from=deckIndex(deck,pageOf(deck)),to=deckIndex(deck,id);if(to<0)return;
    showPage(deck,id,to>from?'next':to<from?'back':null,shown=>{const choice=cardChoice(shown);return choice && shown.querySelector('.agent-review-op[data-deck-choice="'+choice+'"]:not([disabled])') || shown;});
  };
  const toggleFold=deck=>{const run=deck.dataset.agentReviewDeck;if(deckFolded.has(run))deckFolded.delete(run);else deckFolded.add(run);hydrateDeck(deck);deck.querySelector('[data-deck-fold]')?.focus({preventScroll:true});};
  const syncActions=row=>{
    if(row.hasAttribute('data-deck-card'))return;
    const id=row.dataset.agentReviewItem,hasFeedback=Boolean(row.querySelector('[data-agent-review-feedback]')?.value.trim());
    row.querySelectorAll('[data-agent-review-approve],[data-agent-review-reject],[data-agent-review-inspect]').forEach(button=>{button.disabled=busy.has(id) || hasFeedback && button.hasAttribute('data-agent-review-approve');});
    const reject=row.querySelector('[data-agent-review-reject]'),word=reject && (hasFeedback?globalThis.t.text("workbench.agent-review.reject-feedback"):globalThis.t.text(reject.hasAttribute('data-agent-review-fix')?"workbench.agent-review.checks-fix-first":"workbench.agent-review.reject"));
    write(reject,word);
    const input=row.querySelector('[data-agent-review-feedback]');if(input)input.disabled=busy.has(id);
  };
  const current=(state,control)=>state.lifetime.alive && control.lifetime.alive && control.lifetime.visible && !control.signal?.aborted && state.control.lifetime===control.lifetime && state.control.signal===control.signal;
  const read=async(path,body,control) => {
    const {lifetime,signal}=control;
    const deciding=path==='/api/agent/reviews/decide' && body;
    const options={headers:host.headers?.(),scope:control.requestLifetime,signal:body?lifetime.signal:signal,fallback:globalThis.t.text("workbench.agent-review.unavailable")};
    const items=deciding && !host.decide ? body.items || [body] : [];
    const previous=items.map(pendingKey).find(Boolean);
    const key=previous || (items.length?crypto.randomUUID():undefined);
    const lookup=async error=>{
      const selected=previous?items.filter(item=>pendingKey(item)===key):items;
      const query=new URLSearchParams({submission_key:key});
      for(const item of selected){
        saveDraft(submissionKey(item),key);
        query.append("review_id",item.review_id);
      }
      lifetime.assertCurrent();
      // A second transport failure leaves the write unknown. The next attempt checks the same submission, without a POST.
      let saved;
      try{saved=await molisWorkRequest(host.route('/api/agent/reviews?'+query),options);}
      catch(failure){if(failure?.name==='AbortError')throw failure;throw error;}
      if(!Array.isArray(saved?.results))throw error;
      const byId=new Map(saved.results.map(row=>[row.review_id,row]));
      const missing=new Map((saved.not_saved || []).map(row=>[row.review_id,row.version]));
      const results=selected.map(item=>{
        const row=byId.get(item.review_id),matched=row?.receipt && row.version===item.version;
        // Empty lookups can race a save. Only a receipt or a positive absence check ends the lookup.
        const absent=missing.has(item.review_id) && missing.get(item.review_id)===item.version;
        if((matched || absent) && pendingKey(item)===key)saveDraft(submissionKey(item),null);
        return matched?row:{review_id:item.review_id,code:error.code,reason:absent?deckT("workbench.agent-review.not-saved"):error.message};
      });
      if(!results.some(row=>row.receipt)){
        if(selected.some(pendingKey))throw error;
        throw new Error(deckT("workbench.agent-review.not-saved"));
      }
      return body.items?{results}:results[0];
    };
    let data;
    if(previous)data=await lookup(Object.assign(new Error(deckT("common.error.outcome-unknown")),{code:"${UI_HOST_CLIENT_CODES.outcomeUnknown}"}));
    else try{
      data=deciding && host.decide?await host.decide(body,lifetime.signal):await molisWorkRequest(host.route(path),{...options,body,key});
    }catch(error){
      if(!key || !["${UI_HOST_CLIENT_CODES.outcomeUnknown}","${UI_HOST_CLIENT_CODES.invalidResponse}"].includes(error?.code))throw error;
      data=await lookup(error);
    }
    lifetime.assertCurrent(body?undefined:signal);return data;
  };
  // scope.runSession lists every run of one runtime session; scope.limit keeps open items plus that much settled history; 0 keeps the open ones alone and offers no older.
  const show=async(container,refs,sessionId,workspaceId,scope,control) => {
    if(!container || !control.lifetime.visible || control.signal?.aborted) return;
    let state=mounts.get(container);
    if(!state) {
      const lifetime=host.mountPluginClient(container);if(!lifetime)return;
      state={key:'',ticket:0,refs:[],more:0,control,lifetime}; mounts.set(container,state);
      lifetime.own(()=>{state.ticket++;if(mounts.get(container)===state)mounts.delete(container);});
      state.lifetime.listen(container,'click',event=>{if(!event.target.closest('[data-review-more]'))return;state.more+=50;void show(container,state.refs,state.sessionId,state.workspaceId,state.scope,state.control);});
      state.lifetime.listen(container,'change',event=>{
        if(event.target.matches('[data-deck-folder]'))saveDraft(folderKey(cardId(event.target.closest('[data-deck-card]'))),event.target.value);
      });
      state.lifetime.listen(container,'input',event=>{
        if(event.target.matches('[data-agent-review-feedback]')){
          const row=event.target.closest('[data-agent-review-item]');saveFeedback(row.dataset.agentReviewItem,event.target.value);
          const deck=row.hasAttribute('data-deck-card')?row.closest('[data-agent-review-deck]'):null;
          if(deck){
            // Typing is already an answer. Turning the page must never send a previous approval.
            const id=cardId(row);
            saveChoice(id,event.target.value.trim()?{version:row.dataset.agentReviewVersion,choice:'note'}:null);
            deckReturned.delete(id);deckStatus.delete(deck.dataset.agentReviewDeck);hydrateDeck(deck);
          }else syncActions(row);
          return;
        }
        if(!event.target.matches('[data-review-recovery-reason]'))return;
        const row=event.target.closest('[data-agent-review-item]');
        recoveryDrafts.set(row.dataset.agentReviewItem,{reason:row.querySelector('[data-review-recovery-reason]')?.value || ''});
      });
      // One submission of a round's deck: the answered cards only (deckDecisions), confirmed where the Host asks, then each card's own
      // result. A saved answer leaves the deck as that operation's result row; a card handed back keeps its place and says why.
      const submitDeck=async deck=>{
        const run=deck.dataset.agentReviewDeck,cards=deckCards(deck);
        if(deckBusy.has(run))return;
        const answers=()=>cards.map(card=>{const choice=cardChoice(card);return {review_id:cardId(card),version:card.dataset.agentReviewVersion,choice,
          note:choice==='fix'?card.querySelector('[data-deck-choice=fix]')?.dataset.agentReviewNote || '':noteOf(card),folder:folderOf(card)};});
        const picks=answers(),plan=deckDecisions(picks,cards.length>1 && !host.decide),sending=[...plan.items,...plan.singles];
        if(!sending.length)return;
        const cardOf=id=>cards.find(card=>cardId(card)===id);
        if(host.confirm){
          const lines=sending.map(input=>STATE_WORD[cardChoice(cardOf(input.review_id))]()+' · '+labelOf(cardOf(input.review_id)));
          if(!await host.confirm(deckT("workbench.agent-review.deck-confirm",{n:sending.length})+'\\n'+lines.join('\\n'))){
            if(cards.length===1)saveChoice(cardId(cards[0]),null);
            if(deck.isConnected)hydrateDeck(deck);return;
          }
        }
        const control=state.control,scopeKey=state.key,scope={workspaceId:state.workspaceId,sessionId:state.sessionId},hadFocus=container.contains(document.activeElement);
        if(!current(state,control) || deckBusy.has(run) || !deck.isConnected || JSON.stringify(picks)!==JSON.stringify(answers()))return;
        deckBusy.add(run);sending.forEach(input=>busy.add(input.review_id));deckStatus.delete(run);hydrateDeck(deck);
        const results=[];let failure=null;
        const one=async input=>{
          try{const {receipt}=await read('/api/agent/reviews/decide',input,control);return {review_id:input.review_id,receipt};}
          catch(error){if(error?.name==='AbortError' || pendingKey(input))throw error;return {review_id:input.review_id,code:error?.code || '',reason:error?.message || ''};}
        };
        const work=async()=>{
          if(plan.items.length){const data=await read('/api/agent/reviews/decide',{items:plan.items},control);results.push(...(Array.isArray(data?.results)?data.results:[]));}
          for(const input of plan.singles)results.push(await one(input));
        };
        const submit=deck.querySelector('[data-deck-submit]');
        try{await (submit && typeof globalThis.molisBusy==='function'?globalThis.molisBusy(submit,work):work());}
        catch(error){failure=error;}
        finally{deckBusy.delete(run);sending.forEach(input=>busy.delete(input.review_id));}
        if(!current(state,control) || scopeKey!==state.key)return;
        let saved=0;const returned=[];
        for(const result of results){
          const input=sending.find(item=>item.review_id===result.review_id),card=cardOf(result.review_id);if(!input || !card)continue;
          if(!result.receipt && pendingKey(input))continue;
          saveChoice(result.review_id,null);
          if(result.receipt){saved++;saveDraft(folderKey(result.review_id),null);deckReturned.delete(result.review_id);if(!result.receipt.delivery_error)saveFeedback(result.review_id,'');}
          else{returned.push(result.review_id);deckReturned.set(result.review_id,{version:input.version,label:labelOf(card),code:result.code,reason:reasonText(result.reason)});}
        }
        const said=failure?failure.message || deckT("workbench.agent-review.unavailable")
          :[saved?deckT("workbench.agent-review.deck-saved",{n:saved}):'',returned.length?deckT("workbench.agent-review.deck-returned",{n:returned.length}):''].filter(Boolean).join(' ');
        if(said)deckStatus.set(run,{text:said,alert:Boolean(failure),...(failure?{error:failure}:{})});
        if(returned.length)deckPages.set(run,returned[0]);else if(!failure)deckPages.delete(run);
        for(const result of results)if(result.receipt)await host.onDecision?.({...scope,receipt:result.receipt,error:null});
        if(failure)await host.onDecision?.({...scope,receipt:null,error:failure.message});
        if(!current(state,control))return;
        if(deck.isConnected)hydrateDeck(deck);
        await show(container,state.refs,state.sessionId,state.workspaceId,state.scope,state.control);
        // Someone who has gone on to something else meanwhile, as to write a message, is not called back.
        if(!hadFocus || !keyboardIn(container) || !current(state,control) || scopeKey!==state.key)return;
        // The keyboard lands on what the submission left: the first card handed back, else the first answer's result.
        let target=null;
        if(returned.length){const card=[...container.querySelectorAll('[data-deck-card]')].find(item=>cardId(item)===returned[0]);target=card && !card.hidden?card.querySelector('.agent-review-op.is-default:not([disabled])') || card:null;}
        else if(failure)target=[...container.querySelectorAll('[data-agent-review-deck]')].find(item=>item.dataset.agentReviewDeck===run)?.querySelector('[data-deck-submit]:not([disabled]),[data-deck-card]:not([hidden])') || null;
        else{const row=[...container.querySelectorAll('[data-agent-review-item]')].find(item=>item.dataset.agentReviewItem===sending[0].review_id && !item.hasAttribute('data-deck-card'));
          // Where only what waits is listed there is no result to land on: the card that still waits takes it.
          target=row?row.querySelector(':scope > details > summary') || row:[...container.querySelectorAll('[data-agent-review-deck]')].find(item=>item.dataset.agentReviewDeck===run)?.querySelector('[data-deck-card]:not([hidden])') || null;}
        if(target){if(!target.matches('button,summary,input,textarea,select,[tabindex]'))target.tabIndex=-1;target.focus({preventScroll:true});target.scrollIntoView?.({block:'nearest'});}
      };
      const choose=async(deck,card,value)=>{
        if(!card || deckBusy.has(deck.dataset.agentReviewDeck) || busy.has(cardId(card)))return;
        if(value!=='later' && (value==='note')!==Boolean(noteOf(card).trim()))return;
        saveChoice(cardId(card),{version:card.dataset.agentReviewVersion,choice:value});
        deckReturned.delete(cardId(card));deckStatus.delete(deck.dataset.agentReviewDeck);
        // One card: the answer is the submission. 「稍后处理」 only leaves it pending.
        if(deckCards(deck).length===1){hydrateDeck(deck);if(value!=='later')await submitDeck(deck);return;}
        advance(deck,card);
      };
      const deckClick=(event,deck)=>{
        const target=event.target.closest('[data-deck-fold],[data-deck-more],[data-deck-choice],[data-deck-page],[data-deck-goto],[data-deck-submit]');
        if(!target || !deck.contains(target) || target.disabled)return;
        if(target.hasAttribute('data-deck-fold')){toggleFold(deck);return;}
        if(target.hasAttribute('data-deck-more')){const id=cardId(target.closest('[data-deck-card]'));if(deckOpen.has(id))deckOpen.delete(id);else deckOpen.add(id);hydrateDeck(deck);return;}
        if(target.hasAttribute('data-deck-submit')){void submitDeck(deck);return;}
        if(target.dataset.deckChoice){const page=pageOf(deck);void choose(deck,target.closest('[data-deck-card]') || deckCards(deck).find(card=>cardId(card)===page),target.dataset.deckChoice);return;}
        if(target.dataset.deckGoto){gotoCard(deck,target.dataset.deckGoto);return;}
        if(target.dataset.deckPage)turn(deck,target.dataset.deckPage==='next'?1:-1);
      };
      // ↑↓ between the answers and the note line, ↵ confirms (on the card itself: its default, or keeps the answer and moves on), ← → turn,
      // 1–9 answer directly, Esc folds the round into one line, ⌘/Ctrl+↵ submits from the summary. In the note line ↵ sends the note and
      // every other key types; nothing reacts while an input method is composing.
      const deckKey=(event,deck)=>{
        const run=deck.dataset.agentReviewDeck,cards=deckCards(deck),page=pageOf(deck),target=event.target,plain=!event.metaKey && !event.ctrlKey && !event.altKey;
        const other=target.closest('[data-deck-other]');
        if(other){
          if(event.key==='Enter' && plain && !event.shiftKey){event.preventDefault();void choose(deck,other.closest('[data-deck-card]'),'note');}
          else if(event.key==='ArrowUp' && plain && !event.shiftKey && other.selectionStart===0 && other.selectionEnd===0){
            const options=[...other.closest('[data-deck-card]').querySelectorAll('.agent-review-op:not([disabled])')];if(options.length){event.preventDefault();options[options.length-1].focus();}
          }
          return;
        }
        if(target.matches('input,textarea,select,[contenteditable=""],[contenteditable=true]'))return;
        if((event.metaKey || event.ctrlKey) && !event.altKey && event.key==='Enter'){if(page==='summary'){event.preventDefault();void submitDeck(deck);}return;}
        if(!plain)return;
        if(event.key==='Escape'){event.preventDefault();toggleFold(deck);return;}
        if(deckFolded.has(run) || deckBusy.has(run))return;
        if(event.key==='ArrowLeft' || event.key==='ArrowRight'){if(cards.length>1){event.preventDefault();turn(deck,event.key==='ArrowRight'?1:-1);}return;}
        const card=target.closest('[data-deck-card]'),summary=target.closest('[data-deck-summary]');
        if(event.key==='ArrowDown' || event.key==='ArrowUp'){
          const holder=card || summary;if(!holder)return;
          const stops=[...holder.querySelectorAll(card?'.agent-review-op:not([disabled]),[data-deck-other]:not([disabled])':'.agent-review-sum__row:not([disabled]),[data-deck-submit]:not([disabled])')];
          if(!stops.length)return;event.preventDefault();
          const at=stops.indexOf(target),next=at<0?stops[event.key==='ArrowDown'?0:stops.length-1]:stops[at+(event.key==='ArrowDown'?1:-1)];next?.focus();return;
        }
        const here=card || (page!=='summary'?cards.find(item=>cardId(item)===page):null);
        if(!here)return;
        if(/^[1-9]$/.test(event.key)){const option=[...here.querySelectorAll('.agent-review-op')][Number(event.key)-1];if(option && !option.disabled){event.preventDefault();void choose(deck,here,option.dataset.deckChoice);}return;}
        if(event.key==='Enter' && target===here){
          const choice=cardChoice(here),fallback=here.dataset.deckDefault;
          if(!choice && fallback){event.preventDefault();void choose(deck,here,fallback);}
          else if(choice && cards.length>1){event.preventDefault();advance(deck,here);}
        }
      };
      const imeTail=makeImeTail();
      state.lifetime.listen(container,'compositionstart',()=>{imeTail.start();});
      state.lifetime.listen(container,'compositionend',event=>{imeTail.ended(event.timeStamp);});
      state.lifetime.listen(container,'focusout',()=>{imeTail.reset();});
      state.lifetime.listen(container,'keydown',event=>{
        if(imeTail.isActive(event) || !event.isTrusted || !state.control.lifetime.visible)return;
        const deck=event.target.closest?.('[data-agent-review-deck]');
        if(deck && container.contains(deck))deckKey(event,deck);
      });
      state.lifetime.listen(container,'click',async event=>{
        if(!event.isTrusted || !state.control.lifetime.visible)return;
        const permission=event.target.closest('[data-agent-review-permission]');
        if(permission && host.permission && container.contains(permission)) {
          const row=permission.closest('[data-agent-review-item]');
          if(await host.permission(permission,row.dataset.agentReviewItem,row.dataset.agentReviewVersion) && current(state,state.control)) {
            void show(container,state.refs,state.sessionId,state.workspaceId,state.scope,state.control);
          }
          return;
        }
        const deck=event.target.closest('[data-agent-review-deck]');
        if(deck && container.contains(deck)){deckClick(event,deck);return;}
        const recoveryButton=event.target.closest('[data-agent-review-inspect],[data-review-said],[data-review-recheck],[data-review-confirm-not],[data-review-acknowledge],[data-review-undo-not]');
        if(recoveryButton && container.contains(recoveryButton)) {
          const row=recoveryButton.closest('[data-agent-review-item]'), review_id=row.dataset.agentReviewItem;
          if(busy.has(review_id))return;
          const control=state.control,scopeKey=state.key, scope={workspaceId:state.workspaceId,sessionId:state.sessionId};
          const holder=row.querySelector('[data-review-recovery]');
          busy.add(review_id); recoveryButton.disabled=true;
          try {
            let data;
            if(recoveryButton.hasAttribute('data-agent-review-inspect'))data=await read('/api/agent/reviews/recovery?review_id='+encodeURIComponent(review_id),undefined,control);
            else if(recoveryButton.dataset.reviewSaid)data=await read('/api/agent/reviews/recovery',{review_id,action:recoveryButton.dataset.reviewSaid},control);
            else if(recoveryButton.hasAttribute('data-review-undo-not')) {
              data=await read('/api/agent/reviews/recovery',{review_id,action:'undo'},control);
            } else {
              const action=recoveryButton.hasAttribute('data-review-confirm-not')?'not-happened':recoveryButton.hasAttribute('data-review-acknowledge')?'acknowledge':'refresh';
              const panel=row.querySelector('[data-review-recovery-view]');
              const reason=row.querySelector('[data-review-recovery-reason]')?.value || '';
              data=await read('/api/agent/reviews/recovery',{review_id,action,...(reason.trim()?{reason}:{}),revision:panel?.dataset.reviewRevision},control);
            }
            if(!current(state,control) || scopeKey!==state.key || !container.contains(row))return;
            if(recoveryButton.hasAttribute('data-review-undo-not') || recoveryButton.hasAttribute('data-review-acknowledge') || !data.view.receipt.effect_uncertain) {
              recoveryDrafts.delete(review_id);
              await host.onDecision?.({...scope,receipt:data.view.receipt,error:null});
              if(!current(state,control))return;await show(container,state.refs,state.sessionId,state.workspaceId,state.scope,state.control);
            } else {
              holder.innerHTML=data.html;
              const draft=recoveryDrafts.get(review_id);
              const input=holder.querySelector('[data-review-recovery-reason]');
              if(input && draft)input.value=draft.reason;
            }
          } catch(error) {
            if(current(state,control) && scopeKey===state.key && container.contains(row)) {
              let note=holder.querySelector('[data-review-recovery-error]');
              if(!note){note=document.createElement('p');note.dataset.reviewRecoveryError='';note.setAttribute('role','alert');holder.append(note);}
              molisWorkRequest.show(note,error);
            }
          } finally {busy.delete(review_id);if(control.lifetime.alive)recoveryButton.disabled=false;}
          return;
        }
        // 「改回谨慎」 on a record the efficient workspace tier answered: the Host turns the record's space back to cautious, and the
        // redrawn list no longer offers it; the outcome stays with the record until the list changes again.
        const tierOff=event.target.closest('[data-agent-review-tier-off]');
        if(tierOff && container.contains(tierOff)) {
          const row=tierOff.closest('[data-agent-review-item]'), review_id=row.dataset.agentReviewItem;
          if(busy.has(review_id))return;
          const control=state.control,scopeKey=state.key;
          busy.add(review_id); tierOff.disabled=true;
          try {
            await read('/api/agent/reviews/workspace-tier',{review_id},control);
            if(!current(state,control) || scopeKey!==state.key)return;
            await show(container,state.refs,state.sessionId,state.workspaceId,state.scope,state.control);
            const shown=[...container.querySelectorAll('[data-agent-review-item]')].find(item=>item.dataset.agentReviewItem===review_id);
            const done=document.createElement('p');done.className='agent-review-rule';done.tabIndex=-1;done.setAttribute('role','status');done.textContent=globalThis.t.text("workbench.authorization.command-tier-off");
            const footer=shown?.querySelector('.agent-review-settled');if(footer){footer.append(done);done.focus({preventScroll:true});}
          } catch(error) {
            if(current(state,control) && scopeKey===state.key && container.contains(row)) {
              let note=row.querySelector('[data-review-error]');
              if(!note){note=document.createElement('p');note.dataset.reviewError='';note.className='agent-review-error';note.setAttribute('role','alert');row.append(note);}
              molisWorkRequest.show(note,error);
            }
          } finally {busy.delete(review_id);if(control.lifetime.alive && tierOff.isConnected)tierOff.disabled=false;}
          return;
        }
        const button=event.target.closest('[data-agent-review-approve],[data-agent-review-reject]');
        if(!button || !container.contains(button)) return;
        const review_id=button.dataset.agentReviewApprove || button.dataset.agentReviewReject;
        if(busy.has(review_id)) return;
        const row=button.closest('[data-agent-review-item]'),version=row.dataset.agentReviewVersion,note=row.querySelector('[data-agent-review-feedback]')?.value.trim() || (button.dataset.agentReviewReject ? button.dataset.agentReviewNote : '') || '';
        if(button.dataset.agentReviewApprove && note)return;
        busy.add(review_id); syncActions(row);
        const control=state.control,scopeKey=state.key,scope={workspaceId:state.workspaceId,sessionId:state.sessionId};let receipt=null,decisionError=null,attempted=false;
        const remember=Boolean(button.dataset.agentReviewApprove && row.querySelector('[data-agent-review-remember]')?.checked);
        try { if(host.confirm && !await host.confirm(button.textContent+'\\n'+row.textContent))return;if(!current(state,control))return;attempted=true;({receipt}=await read('/api/agent/reviews/decide',{review_id,version,decision:button.dataset.agentReviewApprove ? 'approve' : 'reject',...(note?{note}: {}),...(remember?{remember:'permanent'}:{})},control));if(!receipt.delivery_error)saveFeedback(review_id,''); }
        catch(error) {
          decisionError=error.message;
          if(!current(state,control) || scopeKey!==state.key)return;
          const row=button.closest('[data-agent-review-item]');
          let note=row.querySelector('[data-review-error]');
          if(!note){note=document.createElement('p');note.dataset.reviewError='';note.className='agent-review-error';note.setAttribute('role','alert');row.append(note);}
          molisWorkRequest.show(note,error);
        } finally {busy.delete(review_id);if(current(state,control) && scopeKey===state.key){syncActions(row);if(attempted)await host.onDecision?.({...scope,receipt,error:decisionError});if(current(state,control))void show(container,state.refs,state.sessionId,state.workspaceId,state.scope,state.control);}else if(current(state,state.control)){void show(container,state.refs,state.sessionId,state.workspaceId,state.scope,state.control);}}
      });
    }
    control={...control,requestLifetime:state.lifetime};state.control=control;
    const key=JSON.stringify([refs,sessionId,workspaceId,scope?.runSession || null,scope?.handing || null]); const ticket=++state.ticket;
    if(state.key!==key){container.replaceChildren();delete container.dataset.reviewHtml;state.key=key;state.more=0;}
    state.refs=refs;state.sessionId=sessionId;state.workspaceId=workspaceId;state.scope=scope;
    if(!refs.length && !sessionId && !workspaceId && !scope?.runSession && !scope?.handing) {container.hidden=true;return;}
    try {
      const query=new URLSearchParams();if(sessionId)query.set('session_id',sessionId);if(workspaceId)query.set('workspace_id',workspaceId);refs.forEach(ref=>query.append('run_id',ref.run_id));
      if(scope?.runSession)query.set('run_session_id',scope.runSession);if(scope?.handing)query.set('handing','1');if(scope?.limit!==undefined)query.set('limit',String(scope.limit+state.more));
      const data=await read('/api/agent/reviews?'+query,undefined,control);
      if(!current(state,control) || ticket!==state.ticket || key!==state.key) return;
      container.hidden=data.reviews.length===0;
      container.querySelector('[data-review-load-error]')?.remove();
      if(container.dataset.reviewHtml!==data.html) {
        const detailKey=item=>{const row=item.closest('[data-agent-review-item]');return JSON.stringify([row?.dataset.agentReviewItem,row?.dataset.agentReviewPhase,item.dataset.reviewDetail]);};
        const details=new Map([...container.querySelectorAll('details[data-review-detail]')].map(item=>[detailKey(item),item.open]));
        const panels=new Map([...container.querySelectorAll('[data-review-recovery-view]')].map(panel=>[panel.closest('[data-agent-review-item]').dataset.agentReviewItem,panel]));
        // A deck's control is found again by its key (agent-review-surface.ts data-deck-key): the cards are redrawn, the answers laid back on.
        const deckFocus=container.contains(document.activeElement)?document.activeElement.closest('[data-deck-key]'):null;
        const deckFocusRun=deckFocus?.closest('[data-agent-review-deck]')?.dataset.agentReviewDeck;
        const deckFocusKey=deckFocus?.dataset.deckKey || null,deckFocusRange=deckFocus && document.activeElement.matches('textarea')?[document.activeElement.selectionStart,document.activeElement.selectionEnd,document.activeElement.selectionDirection]:null;
        const focused=container.contains(document.activeElement) && !deckFocus && document.activeElement.matches('[data-agent-review-feedback]') ? {id:document.activeElement.closest('[data-agent-review-item]').dataset.agentReviewItem,start:document.activeElement.selectionStart,end:document.activeElement.selectionEnd,direction:document.activeElement.selectionDirection}:null;
        const choice=container.contains(document.activeElement) && !deckFocus?['approve','reject','remember','inspect','check'].find(name=>document.activeElement.hasAttribute('data-agent-review-'+name)):null;
        const focusedChoice=choice?{id:document.activeElement.closest('[data-agent-review-item]').dataset.agentReviewItem,choice}:null;
        let scroller=container.parentElement;while(scroller && scroller.scrollHeight<=scroller.clientHeight)scroller=scroller.parentElement;
        const visibleTop=scroller?.getBoundingClientRect().top || 0;
        const anchor=scroller?.scrollTop>0 ? [...container.querySelectorAll('[data-agent-review-item]')].find(row=>row.getClientRects().length>0 && row.getBoundingClientRect().bottom>visibleTop) : null;
        const anchorId=anchor?.dataset.agentReviewItem,anchorTop=anchor?.getBoundingClientRect().top;
        container.innerHTML=data.html;
        container.querySelectorAll('[data-agent-review-item]').forEach(row=>{const holder=row.querySelector('[data-review-recovery]'),panel=panels.get(row.dataset.agentReviewItem);if(holder && panel)holder.append(panel);});
        container.querySelectorAll('details[data-review-detail]').forEach(item=>{const open=details.get(detailKey(item));if(open!==undefined)item.open=open;});
        container.querySelectorAll('[data-agent-review-feedback]').forEach(input=>{
          const id=input.closest('[data-agent-review-item]').dataset.agentReviewItem;input.value=readFeedback(id);
          if(focused?.id===id){input.focus({preventScroll:true});input.setSelectionRange(focused.start,focused.end,focused.direction);}
        });
        container.querySelectorAll('[data-agent-review-deck]').forEach(hydrateDeck);
        if(focusedChoice){
          const row=[...container.querySelectorAll('[data-agent-review-item]')].find(item=>item.dataset.agentReviewItem===focusedChoice.id);
          const next=row?.querySelector('[data-agent-review-'+focusedChoice.choice+']')||row||container;
          if(next===row||next===container)next.tabIndex=-1;
          next.focus({preventScroll:true});
        }
        if(deckFocusKey){
          const deck=[...container.querySelectorAll('[data-agent-review-deck]')].find(item=>item.dataset.agentReviewDeck===deckFocusRun);
          const next=deck && [...deck.querySelectorAll('[data-deck-key]')].find(item=>item.dataset.deckKey===deckFocusKey && !item.disabled && item.getClientRects().length>0);
          if(next){next.focus({preventScroll:true});if(deckFocusRange && next.matches('textarea'))next.setSelectionRange(...deckFocusRange);}
        }
        if(anchorId && scroller){const next=[...container.querySelectorAll('[data-agent-review-item]')].find(row=>row.dataset.agentReviewItem===anchorId);if(next)scroller.scrollTop+=next.getBoundingClientRect().top-anchorTop;}
      }
      container.dataset.reviewHtml=data.html;
      container.querySelectorAll('[data-agent-review-item]').forEach(syncActions);
      container.querySelectorAll('[data-agent-review-deck]').forEach(hydrateDeck);
      // Older settled history is one click away rather than resent on every refresh.
      let more=container.querySelector(':scope > [data-review-more]');
      // As with every word here (write): what is there already is left alone.
      if(data.omitted>0 && scope?.limit!==0){const word=globalThis.t.text("workbench.agent-review.older", { count: data.omitted });if(!more){more=document.createElement('button');more.type='button';more.className='mw-btn mw-btn--ghost';more.dataset.reviewMore='';}if(more!==container.lastElementChild)container.append(more);write(more,word);}
      else more?.remove();
    } catch(error) {
      if(!current(state,control) || ticket!==state.ticket) return;
      container.hidden=false;
      let note=container.querySelector('[data-review-load-error]');
      if(!note){note=document.createElement('p');note.dataset.reviewLoadError='';note.setAttribute('role','alert');container.prepend(note);}
      molisWorkRequest.show(note,error);note.prepend(document.createTextNode(globalThis.t.text("workbench.agent-review.refresh-failed")));
    }
  };
  return show;
}`;
