import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { TEAM_ID_HEADER, type TeamSpaceStatus } from "@molis-ai/molis-work-contracts/platform/storage";
import { cloudServiceEndpoint } from "./cloud-im-client.js";
import type { TeamAiAuthority } from "./team-ai.js";
import { requestTeamJson, teamPolicyDenied, teamReadOnlyError } from "./team-spaces.js";
import { deskFiles, deskIdentity, type WorkProduct } from "./team-workbench-files.js";
import { readLocalWebBody, requestAbortSignal, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";

type Payload = Record<string, unknown>;
export function deskTransport(authority: TeamAiAuthority, member: string, workbenchEpoch: number, signal: AbortSignal) {
  const { lease, teamId, assertCurrent } = authority;
  return async (query: Record<string,string>, body?: Payload) => {
    assertCurrent();
    const endpoint = cloudServiceEndpoint()?.endpoint;
    if (!endpoint) throw new Error("SYNC_UNAVAILABLE");
    const dest = new URL("/v1/team/workbench", endpoint);
    dest.search = new URLSearchParams(query).toString();
    const response = await requestTeamJson(lease, signal, token => fetch(dest, {
      method: body ? "POST" : "GET", signal, redirect: "error",
      headers: { Authorization: "Bearer " + token, [TEAM_ID_HEADER]: teamId, "Content-Type": "application/json" },
      ...(body && { body: JSON.stringify({ ...body, replaces: undefined, member, workbenchEpoch }) }),
    }), assertCurrent);
    assertCurrent();
    if (response.data?.member !== undefined && response.data.member !== member) throw teamPolicyDenied();
    if (response.status===403 || response.status===401) throw teamPolicyDenied();
    if (response.status===409) throw new ActionError("actions.conflict","Work product changed", {text_key:"workbench.desk.conflict"});
    if (response.status===413) throw new ActionError("actions.input_too_large","Work product exceeds storage limit",{text_key:"workbench.desk.large"});
    if (response.status===400) throw new ActionError("actions.input_invalid","Invalid work product",{text_key:"common.error.invalid"});
    if (!response.ok || !response.data) throw new Error("SYNC_UNAVAILABLE");
    return response.data;
  };
}

function product(data: Payload): WorkProduct {
  const {item,title,content,kind,revision,operationId,trashed}=data;
  if (typeof item!=="string" || !/^[a-zA-Z0-9_-]{1,96}$/u.test(item) ||
      typeof title!=="string" || !title.trim() || title.length>256 || typeof content!=="string" ||
      typeof kind!=="string" || !["document","note","table","task","slides","attachment","plugin"].includes(kind) ||
      typeof revision!=="number" || !Number.isSafeInteger(revision) || revision<0 ||
      typeof operationId!=="string" || !/^[a-zA-Z0-9_-]{1,96}$/u.test(operationId) || (trashed!==undefined && typeof trashed!=="boolean"))
    throw new ActionError("actions.input_invalid","Invalid work product",{text_key:"common.error.invalid"});
  return {item,title,content,kind,revision,operationId,trashed:trashed===true};
}

export async function handleTeamWorkbench(req: IncomingMessage, res: ServerResponse, url: URL, authority: TeamAiAuthority,
    home: string, status: () => TeamSpaceStatus | null) {
  const control=requestAbortSignal(req,res);
  try {
    const current=status();
    if (!current || current.teamId!==authority.teamId) throw teamPolicyDenied();
    const member=current.membershipId;
    const check=()=>{
      authority.assertCurrent();
      if (status()?.membershipId!==member || status()?.workbenchEpoch!==current.workbenchEpoch || status()?.role!==current.role || status()?.readOnly!==current.readOnly) throw teamPolicyDenied();
    };
    const send=deskTransport({...authority,assertCurrent:check},member,current.workbenchEpoch,AbortSignal.any([authority.lease.signal,control.signal,AbortSignal.timeout(20000)]));
    const files=deskFiles(home,deskIdentity(current),check);
    const finish=(value: unknown)=>{check();res.setHeader("Cache-Control","no-store");sendLocalWebJson(res,200,value);};
    if (req.method==="POST") {
      const body=await readLocalWebBody(req,520000);
      if (body.teamId!==current.teamId || body.member!==member || body.workbenchEpoch!==current.workbenchEpoch) throw teamPolicyDenied();
      if (current.readOnly) throw teamReadOnlyError();
      if (body.action!=="save") {finish(await send({},body));return;}
      const row=product(body);
      if (row.item.startsWith("native_")) throw teamPolicyDenied();
      if (body.replaces && typeof body.replaces==="object" && "item" in body.replaces && "operationId" in body.replaces) {
        const {item,operationId}=body.replaces;
        if (row.revision!==0 || typeof item!=="string" || item===row.item || typeof operationId!=="string" ||
            files.get("pending",item)?.operationId!==operationId) throw teamPolicyDenied();
        row.replaces={item,operationId};
      }
      const existing=files.get("pending",row.item);
      if (existing && row.operationId===existing.operationId && existing.replaces) row.replaces=existing.replaces;
      if (existing && JSON.stringify(existing)!==JSON.stringify(row))
        throw new ActionError("actions.conflict","Unsent version still pending",{text_key:"workbench.desk.conflict"});
      files.put("pending",row);
      try {
        const result=await send({},{action:"save",...row});
        if (result.accepted!==true) throw new Error("DESK_NOT_SAVED");
        check();
        files.ack(row);
        finish({accepted:true});
      } catch (error) {
        check();
        if (error instanceof ActionError) throw error;
        finish({pending:true});
      }
      return;
    }
    if (req.method!=="GET" || url.searchParams.get("teamId")!==current.teamId) throw teamPolicyDenied();
    const param=(name:string)=>url.searchParams.get(name)??"";
    const action=param("action"),desk=param("desk"),item=param("item"),after=param("after");
    if (desk && current.role!=="OWNER") throw teamPolicyDenied();
    if (!desk && action==="pending") {finish({rows:files.list("pending")});return;}
    if (desk || (action!=="list" && action!=="read")) {
      finish(await send({action,desk,item,after}));return;
    }
    try {
      const result=await send({action,item,after});
      if (!Array.isArray(result.rows)) throw new Error("DESK_INVALID_RESPONSE");
      if (action==="read" && result.rows[0]?.item===item) files.put("cache",result.rows[0]);
      finish(result);
    } catch(error) {
      check();
      if (error instanceof ActionError) throw error;
      const rows=action==="read"?[files.get("cache",item)].filter(Boolean):files.list("cache").filter(r=>r.item>after);
      if (rows.length===0) throw error;
      finish({rows,offline:true});
    }
  } catch (error) {
    sendLocalWebRefusal(res,error instanceof ActionError ? error :
      new ActionError("actions.unavailable","Team workbench unavailable",{text_key:"common.error.unavailable"}));
  } finally { control.dispose(); }
}
