import { readFile } from "node:fs/promises";
import path from "node:path";
import { WEB_CONTROL_TOKEN_RELATIVE_PATH } from "./web-control-token.js";
import { actionGatewayHomeId } from "./action-call-log.js";
import { createMcpClientProof } from "./mcp-client-credentials.js";
import { ActionError, type ActionClient, type ActionCallContext, type ActionReference, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import { currentCallId, markCallRecorded, newCallId } from "@molis-ai/molis-work-kernel";
import { actionErrorFromResponse } from "@molis-ai/molis-work-plugin-sdk";
import { modelUncertainDelivery, postToResidentHost, residentHostOrigin, type ResidentHostAnswer } from "./resident-host-request.js";

/** The resident Host's one internal loopback address; every forwarding process names what it asks for in `operation` (header and body). */
export const ACTION_GATEWAY_PATH = "/api/internal/action-service";
export { ACTION_GATEWAY_OPERATION_HEADER, ACTION_GATEWAY_OPERATIONS, actionGatewayHomeId, type ActionGatewayOperation } from "./action-call-log.js";

/**
 * A transport, not an execution fallback. Invocation failures are never retried here. The request itself is the one POST
 * every process that forwards to the resident Host makes (`postToResidentHost`); this class keeps what is the action
 * gateway's own: the Home, client and project envelope, the Host instance, and how each failure is named.
 */
export class LocalActionGatewayClient implements ActionClient {
  private readonly origin: string;
  private instance?: string;
  private credential?:Promise<string|null>;
  constructor(private readonly options: { url: string; homeDirectory: string; credentialHomeDirectory?: string; clientId: string; projectId: string | null; controlToken?: string; runtimeSessionId?: string; instanceId?: string }) {
    this.origin = residentHostOrigin(options.url);
    this.instance = options.instanceId;
  }
  get instanceId(): string | undefined { return this.instance; }
  async discover(caller: ActionCallContext): Promise<ActionView[]> {
    this.checkCaller(caller);
    const reply = await this.request({ operation: "discover" }, caller);
    if (typeof reply.instance_id !== "string" || !Array.isArray(reply.actions)) throw new ActionError("actions.transport_invalid", "Invalid action directory response", { text_key: "common.error.invalid" });
    this.instance = reply.instance_id;
    return reply.actions as ActionView[];
  }
  async discoverOne(caller: ActionCallContext, reference: ActionReference): Promise<ActionView | undefined> {
    this.checkCaller(caller);
    const expectedInstance = this.instance;
    const reply = await this.request({
      operation: "discoverOne",
      ...(expectedInstance ? { instance_id: expectedInstance } : {}),
      capability: { capability_id: reference.capability_id, ...(reference.provider_id ? { provider_id: reference.provider_id } : {}) },
    }, caller);
    if (typeof reply.instance_id !== "string" || !(reply.action === null || (reply.action && typeof reply.action === "object" && !Array.isArray(reply.action)))) {
      throw new ActionError("actions.transport_invalid", "Invalid action response", { text_key: "common.error.invalid" });
    }
    if (expectedInstance && reply.instance_id !== expectedInstance) {
      throw new ActionError("actions.host_replaced", "Host replaced without replaying the call", { text_key: "workbench.action-gateway.error.replaced" });
    }
    this.instance = reply.instance_id;
    return (reply.action ?? undefined) as ActionView | undefined;
  }
  async invoke<Output = unknown>(caller: ActionCallContext, reference: ActionReference, input: unknown): Promise<Output> {
    this.checkCaller(caller);
    if (!this.instance) throw new ActionError("actions.discovery_required", "Discover actions before using the gateway", { text_key: "common.error.unavailable" });
    const instance = this.instance;
    await caller.validate_authority?.(reference);
    caller.signal?.throwIfAborted();
    const callId = caller.call_id ?? currentCallId() ?? newCallId();
    const reply = await this.request({ operation: "invoke", instance_id: instance, call_id: callId,
      capability: { capability_id: reference.capability_id, ...(reference.provider_id ? { provider_id: reference.provider_id } : {}) }, input }, caller, callId);
    // Another Host answered: the one that took the call may have carried it out.
    if (reply.instance_id !== instance) throw new ActionError("actions.host_replaced", "Host replaced without replaying the call", { text_key: "workbench.action-gateway.error.replaced", recovery: "check_result" });
    return reply.result as Output;
  }
  /** Only a refusal may be returned for an unlisted tool. The resident Host checks the client's current grant. */
  async refuseUnlistedTool(caller: ActionCallContext, name: string, pinned?: ActionReference): Promise<void> {
    this.checkCaller(caller);
    if (!this.instance) throw new ActionError("actions.discovery_required", "Discover actions before using the gateway", { text_key: "common.error.unavailable" });
    const instance = this.instance, callId = caller.call_id ?? currentCallId() ?? newCallId();
    const reply = await this.request({ operation: "invoke", instance_id: instance, call_id: callId, unlisted_tool: name,
      ...(pinned ? { capability: pinned } : {}) }, caller, callId);
    if (reply.instance_id !== instance) throw new ActionError("actions.host_replaced", "Host replaced before discovery completed", { text_key: "common.error.conflict" });
  }
  private checkCaller(caller: ActionCallContext) {
    if (caller.actor_id !== this.options.clientId || caller.project_id !== this.options.projectId || caller.audience !== "mcp") {
      throw new ActionError("actions.scope_mismatch", "Gateway client or project mismatch", { text_key: "common.error.forbidden" });
    }
    const auditActor = this.options.runtimeSessionId === undefined ? undefined : `${this.options.clientId}:${this.options.runtimeSessionId}`;
    if (caller.audit_actor_id !== auditActor || caller.runtime_session_id !== this.options.runtimeSessionId) throw new ActionError("actions.scope_mismatch", "Runtime session audit actor mismatch", { text_key: "common.error.forbidden" });
  }
  private async request(body: Record<string, unknown>, caller: ActionCallContext, callId?: string): Promise<Record<string, unknown>> {
    const invoking = body.operation === "invoke";
    const unavailable = () => new ActionError("actions.service_unavailable", "Action gateway disconnected", { text_key: "workbench.action-gateway.error.disconnected" });
    const token=await (this.credential??=this.options.controlToken!==undefined?Promise.resolve(this.options.controlToken):readFile(path.join(this.options.homeDirectory,WEB_CONTROL_TOKEN_RELATIVE_PATH),"utf8").then(value=>value.trim(),()=>null));
    if(token===null)throw unavailable();
    let answer: ResidentHostAnswer | null;
    try {
      const boundInstance = invoking ? this.instance ?? null : typeof body.instance_id === "string" ? body.instance_id : null;
      answer = await postToResidentHost({ origin: this.origin, homeDirectory: this.options.homeDirectory, controlToken: token,
        clientProof: createMcpClientProof(this.options.credentialHomeDirectory ?? this.options.homeDirectory, this.options.clientId, this.options.homeDirectory, boundInstance),
        path: ACTION_GATEWAY_PATH, homeId: actionGatewayHomeId(this.options.homeDirectory), signal: caller.signal, uncertain: modelUncertainDelivery("Check the original result; it is not retried automatically."),
        body: { ...body, home_id: actionGatewayHomeId(this.options.homeDirectory),
          project_id: this.options.projectId, ...(this.options.runtimeSessionId === undefined ? {} : { runtime_session_id: this.options.runtimeSessionId }) } });
    } catch (error) {
      // A discovery changes nothing: a connection that breaks or a reply that never completes is the service not being there, not an outcome to check.
      if (!invoking && error instanceof ActionError && error.code === "actions.delivery_unknown") throw unavailable();
      throw error;
    }
    // Nothing was sent: no control token in this Home, or nothing listens at the address.
    if (!answer) throw unavailable();
    const reply = answer.body;
    // The Host names the number of an invocation when it wrote a row for it, in a failure's body as in a success's; only then may this
    // process show that number to a person. A number it did not send is not taken.
    if (callId && reply.call_id === callId && currentCallId() === callId) markCallRecorded();
    if (!answer.ok) throw actionErrorFromResponse(answer.status, reply);
    return reply;
  }
}
