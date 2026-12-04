import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { connectorAuthorizationStatus, cancelConnectorAuthorization } from "./connector-authorization-status.js";
import { startConnectorSetupSubmission } from "./connector-setup-submission.js";
import { localMcpEnvironment, validateLocalMcpLaunch } from "./connector-local-mcp.js";
import { connectLocalMcp } from "./connector-local-mcp-setup.js";
import { withConnectorRequest } from "./connector-lifecycle.js";
import { withConnectorConnections } from "./connector-connection-store.js";
import type { ConnectorMcpDirectory } from "./connector-mcp-actions.js";

/** Both the protected form and credential-free execution action consume the same prepared authority. */
export async function submitLocalMcpSetup(home: string, id: string, environment: Record<string, string> | undefined,
  remember: ConnectorMcpDirectory["remember"], control: { signal?: AbortSignal; beforeEffect(): void | Promise<void> }) {
  const request = connectorAuthorizationStatus(home, id), setup = request?.setup, plan = setup?.local_setup;
  if (environment === undefined && plan && request?.commit_held && ["prepared", "pending"].includes(request.status)) return {
    status: "pending" as const, authorization_id: id, awaiting_intent: true, intent_revision: request.intent_revision,
    reason: "接入因新要求暂缓；请结合最新要求，使用“按最新要求保留或取消接入”确认意图，再继续。",
  };
  if (!setup || !plan || request?.status !== "prepared") throw connectorErrors["connector.connection.invalid"]("本地接入请求已开始或结束，请查看当前状态");
  if (environment === undefined && plan.environment_names.length) return { status: "needs_person" as const, authorization_id: id, url: `/capabilities/connections?setup=${id}` };
  // A program removed since preparation leaves the request prepared: the person installs it again and checks from the same page.
  const launch = { executable: plan.source.executable, args: plan.args, cwd: plan.cwd, environment_names: plan.environment_names };
  validateLocalMcpLaunch(launch);
  const values = localMcpEnvironment(launch, environment ?? {});
  await control.beforeEffect(); control.signal?.throwIfAborted();
  const pending = startConnectorSetupSubmission(home, id, setup)!;
  // What the connection was when the person submitted: a connection changed or removed meanwhile is not overwritten.
  const submitted = setup.connection_id ? withConnectorConnections(home, store => store.get(setup.connection_id!)?.updated_at, true) : undefined;
  const current = async () => {
    await control.beforeEffect(); control.signal?.throwIfAborted(); pending.assertCurrent();
    if (setup.connection_id && withConnectorConnections(home, store => store.get(setup.connection_id!)?.updated_at, true) !== submitted) throw connectorErrors["connector.connection.invalid"]("原连接已变化，请重新准备接入");
  };
  try {
    return await withConnectorRequest(home, id, control.signal, async signal => {
      const result = await connectLocalMcp(home, { displayName: setup.display_name, environment: values,
        connectionId: setup.connection_id, expectedRevision: submitted, launch }, { signal, beforeDispatch: current, submission: pending });
      if (result.status === "connected") remember(result.connectionId, result.tools, result.resources);
      return result;
    });
  } catch (error) {
    if (control.signal?.aborted) cancelConnectorAuthorization(home, id); else pending.fail();
    throw error;
  }
}
