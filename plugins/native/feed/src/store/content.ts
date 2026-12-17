import {canonicalJsonText, isRecord as isObject} from "@molis-ai/molis-work-plugin-sdk";
import {createHash} from 'node:crypto';
import {defineErrorCodes} from '@molis-ai/molis-work-contracts/platform/actions';
import type {SignalDraft} from '../contract/signals.js';
const errors=defineErrorCodes('feed',{signal_invalid_draft:'invalid'});
export function assertSignalDraft(draft:SignalDraft):void{
 const required=[draft.project_id,draft.source_id,draft.provider_dedupe_id,draft.kind,draft.observed_at,draft.raw_event_id,draft.adapter.plugin_id];
 if(required.some(value=>typeof value!=='string'||!value.trim())||(draft.occurred_at!==null&&(typeof draft.occurred_at!=="string"||!Number.isFinite(Date.parse(draft.occurred_at))))||!Number.isFinite(Date.parse(draft.observed_at))||!isObject(draft.payload)||!isObject(draft.provenance))throw errors.signal_invalid_draft('Signal draft has invalid identity, timestamps or payload', { key: 'common.error.invalid' });
}
export function signalContentHash(draft:SignalDraft):string{
 return signalDigest(stableSignalJson({kind:draft.kind,occurred_at:draft.occurred_at,payload:draft.payload,content_refs:draft.content_refs??[],adapter:{plugin_id:draft.adapter.plugin_id},provenance:draft.provenance}));
}
export function stableSignalJson(value:unknown):string{
 return canonicalJsonText(value,"literal")!;
}
export function signalDigest(value:string):string{return createHash('sha256').update(value).digest('hex');}
