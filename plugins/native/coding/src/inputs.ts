import {defineErrorCodes} from '@molis-ai/molis-work-contracts/platform/actions';
import {isDeepStrictEqual} from 'node:util';
import type {PluginDatabase,PluginDatabaseReader} from '@molis-ai/molis-work-contracts/platform/plugin';

const errors=defineErrorCodes('coding',{inputs_invalid:'invalid'});
export interface CodingInputs {draft:string;question_drafts:Record<string,unknown>;revision:number}
export interface CodingInputsWriteResult extends CodingInputs {previous?:CodingInputs}
export const CODING_INPUTS_SCHEMA_SQL=`
 CREATE TABLE IF NOT EXISTS coding_inputs (
  session_id TEXT PRIMARY KEY REFERENCES coding_sessions(session_id) ON DELETE CASCADE, revision INTEGER NOT NULL CHECK(revision>0),
  draft TEXT NOT NULL, questions_json TEXT NOT NULL
 );
 CREATE TABLE IF NOT EXISTS coding_input_versions (
  session_id TEXT PRIMARY KEY, revision INTEGER NOT NULL CHECK(revision>0)
 );



`;

export function validateCodingInputs(draft:unknown,questions:unknown):{draft:string;question_drafts:Record<string,unknown>}{
 if(typeof draft!=='string'||draft.length>100000||!questions||typeof questions!=='object'||Array.isArray(questions)||Object.keys(questions).length>20)
  throw errors.inputs_invalid('草稿格式无效或超过长度限制');
 let encoded:string;try{encoded=JSON.stringify(questions);}catch{throw errors.inputs_invalid('草稿格式无效或超过长度限制');}
 if(encoded.length>100000||!isDeepStrictEqual(questions,JSON.parse(encoded)))throw errors.inputs_invalid('草稿格式无效或超过长度限制');
 return {draft,question_drafts:questions as Record<string,unknown>};
}

/** Validate the draft patch before any other settings in the request are written; expected_input_revision is optional observation only. */
export function codingInputPatch(current:CodingInputs,body:Record<string,unknown>){
 if(body.draft===undefined&&body.question_drafts===undefined)return null;
 if(body.expected_input_revision!==undefined&&(!Number.isSafeInteger(body.expected_input_revision)||(body.expected_input_revision as number)<0))
  throw errors.inputs_invalid('草稿编辑版本无效');
 return {expected:body.expected_input_revision as number|undefined,value:validateCodingInputs(body.draft===undefined?current.draft:body.draft,body.question_drafts===undefined?current.question_drafts:body.question_drafts)};
}

/** Saved user input has one owner and one atomic editing clock, independent of Runtime execution. */
function readInputs(db:PluginDatabaseReader,sessionId:string):CodingInputs {
 if(!db.get('SELECT session_id FROM coding_sessions WHERE session_id=?',[sessionId]))throw errors.inputs_invalid('编码会话不存在');
 const row=db.get('SELECT draft,questions_json,revision FROM coding_inputs WHERE session_id=?',[sessionId]);
 if(row)return {...validateCodingInputs(row.draft,JSON.parse(String(row.questions_json))),revision:Number(row.revision)};
 const clock=db.get('SELECT revision FROM coding_input_versions WHERE session_id=?',[sessionId]);
 return {draft:'',question_drafts:{},revision:Number(clock?.revision??0)};
}
export class CodingInputStore {
 constructor(private readonly db:PluginDatabase){}
 read(sessionId:string):CodingInputs{return readInputs(this.db,sessionId);}
 /** Last-write-wins for local draft saves (D6 / S-117): advances the monotonic clock and returns the overwritten state for one-click undo. */
 async write(beforeEffect:()=>Promise<void>,sessionId:string,expected:number|undefined,patch:Partial<Pick<CodingInputs,'draft'|'question_drafts'>>):Promise<CodingInputsWriteResult>{
  return this.db.transaction(beforeEffect,tx=>{
   const current=readInputs(tx,sessionId);
   if(expected!==undefined&&(!Number.isSafeInteger(expected)||expected<0))throw errors.inputs_invalid('草稿编辑版本无效');
   const next=validateCodingInputs(patch.draft===undefined?current.draft:patch.draft,patch.question_drafts===undefined?current.question_drafts:patch.question_drafts);
   if(isDeepStrictEqual(next,{draft:current.draft,question_drafts:current.question_drafts}))return current;
   const nextRevision=current.revision+1;
   if(!Number.isSafeInteger(nextRevision))throw errors.inputs_invalid('草稿编辑版本无效');
   tx.run('INSERT INTO coding_inputs VALUES (?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision,draft=excluded.draft,questions_json=excluded.questions_json',[sessionId,nextRevision,next.draft,JSON.stringify(next.question_drafts)]);
   tx.run('INSERT INTO coding_input_versions VALUES (?,?) ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision',[sessionId,nextRevision]);
   return {...next,revision:nextRevision,previous:current};
  });
 }
 /** An accepted run clears only the exact revision it started with. */
 async clearIfUnchanged(beforeEffect:()=>Promise<void>,sessionId:string,expected:number):Promise<boolean>{
  return this.db.transaction(beforeEffect,tx=>{
   const current=readInputs(tx,sessionId);
   if(!Number.isSafeInteger(expected)||expected<0||!Number.isSafeInteger(expected+1))throw errors.inputs_invalid('草稿编辑版本无效');
   if(current.revision!==expected||!current.draft)return false;
   tx.run("UPDATE coding_inputs SET draft='',revision=? WHERE session_id=?",[expected+1,sessionId]);
   tx.run('INSERT INTO coding_input_versions VALUES (?,?) ON CONFLICT(session_id) DO UPDATE SET revision=excluded.revision',[sessionId,expected+1]);
   return true;
  });
 }
}
