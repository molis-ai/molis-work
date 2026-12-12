import type { SyncEvent } from '@molis-ai/molis-work-contracts/platform/sync-transport';
import { syncError } from './sync-errors.js';

/** Only an explicit absence within the expected tenant, collection, and key is a missing head. */
export function parseCurrentChange(value:unknown,spaceId:string,namespace:string,key:string):SyncEvent|null {
  const invalid=()=>syncError('invalid','sync.response_invalid');
  if(!value||typeof value!=='object'||!('spaceId' in value)||value.spaceId!==spaceId
    ||!('namespace' in value)||value.namespace!==namespace||!('key' in value)||value.key!==key||!('event' in value))throw invalid();
  const event=value.event;
  if(event===null)return null;
  if(!event||typeof event!=='object'||!('key' in event)||event.key!==key||!('value' in event)
    ||!('operationId' in event)||typeof event.operationId!=='string'||!event.operationId
    ||!('revision' in event)||typeof event.revision!=='number'||!Number.isSafeInteger(event.revision)
    ||!('base' in event)||typeof event.base!=='number'||!Number.isSafeInteger(event.base)||event.base<0||event.revision<=event.base
    ||!('attachments' in event)||!Array.isArray(event.attachments)||event.attachments.length!==0)throw invalid();
  return {key,operationId:event.operationId,revision:event.revision,base:event.base,value:event.value};
}
