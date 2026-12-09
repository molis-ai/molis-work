import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { el, errorMessage } from "./dom.js";
import type { Api, Lifetime, Translate } from "./types.js";
export interface InputValue { draft: string; question_drafts: Record<string, unknown> }
interface InputBase extends InputValue { revision: number }
interface InputState { base: InputBase | null; overwritten: InputBase | null; generation: number; inFlight: { value: InputValue } | null }
export interface InputSnapshot { draft?: string; question_drafts?: Readonly<Record<string, unknown>>; input_revision: number }
interface InputPorts {
 lifetime: Lifetime; root: HTMLElement; current: () => string; api: Api;
 path: (id: string) => string; storageKey: (id: string) => string;
 localDraft: (id: string) => string | undefined; localQuestions: (id: string) => Record<string, unknown> | undefined;
 replace: (id: string, value: InputValue) => void; note: HTMLElement;
 status: (text: string, bad?: boolean) => void; translate: Translate; editing: (id: string) => boolean;
}
export function codingInputs(ports: InputPorts) {
 const {lifetime,root,current,api,path,storageKey,localDraft,localQuestions,replace,note,status}=ports,states=new Map<string, InputState>();
 // A window keeps only words the service has not confirmed (browser/draft.ts): keeping none, its words are the confirmed ones.
 const local=(id: string)=>({draft:localDraft(id)??baseFor(id).base?.draft,question_drafts:localQuestions(id)});
 const readText=ports.translate,notify=(text: string,bad?: boolean)=>status(text,bad);
 const copy=<T>(value: T): T=>structuredClone(value),shape=(value: Partial<InputValue>)=>JSON.stringify({draft:value.draft,question_drafts:value.question_drafts||{}});
 const saved=(value: InputSnapshot): InputBase=>({draft:value.draft||'',question_drafts:copy(value.question_drafts||{}),revision:value.input_revision});
 const valid=(value: unknown): value is InputBase=>!!value&&typeof value==="object"&&"revision" in value&&typeof value.revision==="number"&&"draft" in value&&"question_drafts" in value&&Number.isSafeInteger(value.revision)&&value.revision>=0&&typeof value.draft==='string'&&!!value.question_drafts&&typeof value.question_drafts==='object'&&!Array.isArray(value.question_drafts);
 const key=(id: string)=>storageKey(id)+':input-base';
 const persist=(id: string,base: InputBase)=>{try{sessionStorage.setItem(key(id),JSON.stringify(base));}catch{/* The mounted window still retains its original premise. */}};
 const baseFor=(id: string): InputState=>{
  const held=states.get(id);if(held)return held;
  let base: unknown;try{base=JSON.parse(sessionStorage.getItem(key(id))||'null');}catch{/* Ignore unreadable session cache. */}
  const state: InputState={base:valid(base)?base:null,overwritten:null,generation:0,inFlight:null};states.set(id,state);return state;
 };
 const remember=(id: string,base: InputBase,adopt=false)=>{const state=baseFor(id);if(adopt&&JSON.stringify(state.base)!==JSON.stringify(base))state.generation++;state.base=copy(base);persist(id,base);};
 const node=<T extends keyof HTMLElementTagNameMap>(tag: T,text?: string,cls?: string)=>el(tag,text??'',cls);
 const notice=(id: string)=>{
  if(id!==current())return false;
  if(!baseFor(id).overwritten){note.replaceChildren();note.hidden=true;return false;}
  note.hidden=false;
  if(note.querySelector('[data-coding-input-undo]'))return true;
  note.replaceChildren(node('span',uiText.text('coding.input.overwritten')));
  const button=node('button',uiText.text('coding.input.undo'),'mw-btn mw-btn--link');button.type='button';button.dataset.codingInputUndo='';note.append(button);return true;
 };
 const ack=(id: string,revision: number,value: InputValue)=>{
  if(!Number.isSafeInteger(revision)||revision<0)throw new Error(uiText.text('coding.input.invalid-receipt'));
  const state=baseFor(id);if(!state.base||revision>=state.base.revision)remember(id,{...copy(value),revision});notice(id);
 };
 const write=async(id: string,body: Record<string, unknown>,expected?: number,_premise?: number)=>{
  const state=baseFor(id),base=state.base;
  const value: InputValue={draft:typeof body.draft==='string'?body.draft:base?.draft??'',question_drafts:copy((body.question_drafts??base?.question_drafts??{}) as Record<string, unknown>)};
  const fromRevision=expected??base?.revision,pending={value};
  state.inFlight=pending;
  try{
   const payload=fromRevision===undefined?{...body}:{...body,expected_input_revision:fromRevision};
   const result=await api<{input_revision: number; previous_inputs?: InputBase}>(path(id),'PATCH',payload);
   lifetime.assertCurrent();
   const prev=result.previous_inputs;
   state.overwritten=valid(prev)&&fromRevision!==undefined&&prev.revision!==fromRevision&&shape(prev)!==shape(value)?copy(prev):null;
   ack(id,result.input_revision,value);
   return result;
  }
  catch(error){throw new Error(errorMessage(error),{cause:error});}
  finally{if(state.inFlight===pending)state.inFlight=null;}
 };
 const undo=async()=>{
  const id=current(),prev=baseFor(id).overwritten;
  if(!prev)return;
  await write(id,{draft:prev.draft,question_drafts:copy(prev.question_drafts)});
  if(!lifetime.alive||id!==current())return;
  baseFor(id).overwritten=null;
  replace(id,copy({draft:prev.draft,question_drafts:prev.question_drafts}));
  notice(id);
  notify(uiText.text('coding.input.undone'));
 };
 lifetime.listen(root,'click',event=>{if(event.target instanceof Element&&event.target.closest('[data-coding-input-undo]'))void undo().catch(error=>{if(lifetime.alive)notify(errorMessage(error),true);});});
 return {
  write,notice,premise:(id: string)=>baseFor(id).generation,confirmed:(id: string)=>baseFor(id).base?.draft,
  observe(id: string,value: InputSnapshot){const incoming=saved(value);if(!valid(incoming))throw new Error(readText('coding.input.unreadable'));const state=baseFor(id),mine=local(id),base=state.base;
   if(base&&incoming.revision<base.revision)return;
   if(state.inFlight&&shape(incoming)===shape(state.inFlight.value))return;
   const pristine=base?shape(mine)===shape(base):mine.draft===undefined&&mine.question_drafts===undefined;
   if(pristine&&!ports.editing(id)||shape(mine)===shape(incoming)){remember(id,incoming,true);replace(id,copy(incoming));}
   notice(id);
  },
  accepted(id: string,revision: number | undefined,task: string){const base=baseFor(id).base;if(base&&revision===base.revision+1&&base.draft===task)remember(id,{...base,draft:'',revision});},
 };
}
export type InputEditor = ReturnType<typeof codingInputs>;
