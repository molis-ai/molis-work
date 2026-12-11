import { isLoopbackHostname, loopbackOrigin } from '@molis-ai/molis-work-contracts/platform/loopback';
import { syncError } from './sync-errors.js';

/** The development sync service on this machine (the sync worker's local port). */
const LOCAL_SYNC_ORIGIN = loopbackOrigin(8788);

/** Only a trusted Host configuration selects a destination; never a browser request. */
export function validateSyncEndpoint(input:string):string {
  let url:URL;
  try{url=new URL(input);}catch{throw syncError('invalid','sync.endpoint_invalid');}
  const local=url.origin===LOCAL_SYNC_ORIGIN;
  if(input!==url.origin||url.username||url.password||url.search||url.hash||url.pathname!=='/'
    ||(!local&&(url.protocol!=='https:'||isLoopbackHostname(url.hostname))))throw syncError('invalid','sync.endpoint_origin_required',{local_host:new URL(LOCAL_SYNC_ORIGIN).host});
  return url.origin;
}

export function resolveSyncEndpoint(config:{origin?:string;local:boolean}):string|null {
  if(config.origin&&config.local)throw syncError('invalid','sync.endpoint_modes_conflict');
  if(!config.origin)return config.local?LOCAL_SYNC_ORIGIN:null;
  const origin=validateSyncEndpoint(config.origin);
  if(new URL(origin).protocol!=='https:')throw syncError('invalid','sync.endpoint_local_disabled');
  return origin;
}
