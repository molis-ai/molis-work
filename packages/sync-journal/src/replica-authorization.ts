import { platformErrorKind } from '@molis-ai/molis-work-contracts/platform/actions';

export interface ReplicaScopeOwner {
  authorize(): void;
  authorizeKey?(key:string,value?:unknown):void;
  /**
   * `authorizeKey` for a value this device already holds (its own row or a copy kept for recovery) while the person looks at it or puts
   * it back: nothing leaves the device through these, so an owner whose `authorizeKey` also refuses what may not be exported keeps that
   * refusal out of this one. What is sent and what arrives still go through `authorizeKey`. Absent, `authorizeKey` is used.
   */
  authorizeHeld?(key:string,value:unknown):void;
}
/** The owner's rule for values that only stay here. */
export function heldScope(owner:ReplicaScopeOwner):ReplicaScopeOwner {
  return {authorize:()=>owner.authorize(),authorizeKey:(key,value)=>{
    if(value!==undefined&&owner.authorizeHeld)owner.authorizeHeld(key,value);
    else owner.authorizeKey?.(key,value);
  }};
}
/** Technical history keeps the original business scope; an opaque journal id is never permission to read its body. */
export function authorizeReplicaValue(owner:ReplicaScopeOwner,key:string,value?:unknown):void {
  owner.authorize();owner.authorizeKey?.(key,value);owner.authorize();
}
/** Lists expose only currently reachable keys. Account/lifecycle failures and malformed data still propagate. */
export function replicaKeyVisible(owner:ReplicaScopeOwner,key:string,value?:unknown):boolean {
  owner.authorize();
  try { owner.authorizeKey?.(key,value); }
  catch(error) {
    owner.authorize();
    const kind=error&&typeof error==='object'?(('kind' in error?error.kind:undefined)??('code' in error&&typeof error.code==='string'?platformErrorKind(error.code):undefined)):undefined;
    if(kind==='forbidden')return false;
    throw error;
  }
  owner.authorize();return true;
}
