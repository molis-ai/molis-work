import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { ActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import { memberClientId } from "@molis-ai/molis-work-module-local-collab";
import { isLoopbackHttpOrigin } from "@molis-ai/molis-work-contracts/platform/loopback";
import { hostContinuityActions } from "./continuity-gateway.js";
import { changeMcpClientCredential } from "./mcp-client-credentials.js";
import { registeredHostAction } from "./plugin-registry.js";

/** Local administrator operation. Delegates to the existing protected Host grant owner. Never a mobile endpoint. */
export async function configureMemberActions(input:{hostUrl:string;homeDirectory:string;controlTokenFile:string;memberId:string;projectId:string;role:"owner"|"editor"|"viewer"|"revoked";actions?:readonly ActionReference[]}) {
  const url=new URL(input.hostUrl);
  if(!isLoopbackHttpOrigin(url,{numeric:true}))throw Error("Host URL must be a numeric loopback HTTP origin");
  const token=(await readFile(input.controlTokenFile,"utf8")).trim();
  if(token.length<32 || token.length>512 || /[\r\n\0]/.test(token))throw Error("Invalid Host control token file");
  // This is an explicit local administrator operation, not a request by the forwarding client.
  const clientId=memberClientId(input.memberId);
  if(input.role!=="revoked")changeMcpClientCredential(input.homeDirectory,clientId,"connect");
  const endpoint=new URL("/api/settings/mcp/actions",url);
  const headers=()=>({origin:url.origin,"content-type":"application/json","x-molis-work-control-token":token,"x-molis-work-idempotency-key":randomUUID()});
  // The member's client in this project: its switch there first (on unless revoked), then each continuity action allowed or turned off.
  const switched=await fetch(endpoint,{method:"POST",redirect:"error",signal:AbortSignal.timeout(30000),headers:headers(),
    body:JSON.stringify({client_id:clientId,project_id:input.projectId,client_switch:input.role!=="revoked"})});
  if(!switched.ok)throw new Error(`Host rejected the client switch: ${((await switched.json()) as {code?:string}).code ?? switched.status}`);
  const query=new URLSearchParams({client_id:clientId,project_id:input.projectId});
  const read=await fetch(new URL(`?${query}`,endpoint),{redirect:"error",signal:AbortSignal.timeout(30000),headers:{"x-molis-work-control-token":token}});
  if(!read.ok)throw new Error(`Host could not read current access: ${read.status}`);
  const {entries=[]}=await read.json() as { entries?:ReadonlyArray<{capability_id:string;version:number;provider_id:string;kind?:string}> };
  const results:{capability_id:string;enabled:boolean;status:string}[]=[];
  const actions = input.actions ?? hostContinuityActions();
  for(const action of actions){
    // Fail-closed for viewers: allow only actions proven read-only by the live Host catalog (or built-in query metadata).
    const liveEntry=entries.find(row=>row.capability_id===action.capability_id && row.version===action.version && (!action.provider_id || row.provider_id===action.provider_id));
    const readOnly=liveEntry
      ? liveEntry.kind==="query"
      : (registeredHostAction(action.capability_id,action.version)?.operation==="query" || action.capability_id==="artifacts.read");
    const enabled=input.role!=="revoked" && (input.role!=="viewer" || readOnly);
    const response=await fetch(endpoint,{method:"POST",redirect:"error",signal:AbortSignal.timeout(30000),headers:headers(),
      body:JSON.stringify({client_id:clientId,project_id:input.projectId,...action,enabled})});
    const result=await response.json() as {code?:string};
    if(!response.ok)throw new Error(`Host rejected ${action.capability_id}: ${result.code ?? response.status}. ${results.length} preceding actions applied; rerun after resolving the Host error.`);
    results.push({capability_id:action.capability_id,enabled,status:"saved"});
  }
  return results;
}
