import { withConnectorConnections } from "./connector-connection-store.js";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { CONNECTOR_CLIS, connectCli } from "./connector-cli.js";
import { connectorAuthorizationStatus, reopenFailedCliAuthorization, type ConnectorSetupPlan } from "./connector-authorization-status.js";
import { startConnectorSetupSubmission } from "./connector-setup-submission.js";
import { withConnectorRequest } from "./connector-lifecycle.js";

/** The caller's cancellation and its re-check before each effect. */
interface CliControl { signal?: AbortSignal; beforeEffect(): void | Promise<void> }

export interface CliSetupInput { service_id: string; display_name: string }
/** A request to connect through the client already on this machine: the person installs it themselves; the Host never does. */
export function cliSetupPlan(input: CliSetupInput): ConnectorSetupPlan {
  if (!Object.hasOwn(CONNECTOR_CLIS, input.service_id)) throw connectorErrors["connector.connection.invalid"]("此服务没有已配置的官方 CLI");
  if (!input.display_name.trim() || input.display_name.length > 100) throw connectorErrors["connector.connection.invalid"]("请填写连接名称");
  return { service_id: input.service_id, display_name: input.display_name.trim(), method: "cli" };
}

export function preparedCliRequest(home: string, id: string, service?: string) {
  const request = connectorAuthorizationStatus(home, id), setup = request?.setup;
  if (!setup || setup.method !== "cli" || service && service !== setup.service_id || !(request.status === "prepared" || request.status === "failed")) throw connectorErrors["connector.connection.invalid"]("CLI 接入请求已开始、取消或过期，请查看当前状态");
  return { request, setup };
}

/** A real account check consumes the same prepared request after the person finishes the official CLI login. */
export async function connectPreparedCli(home: string, id: string, control: CliControl, service?: string) {
  const previous = connectorAuthorizationStatus(home, id);
  if (previous?.setup?.method !== "cli" || service && previous.setup.service_id !== service) throw connectorErrors["connector.connection.invalid"]("CLI 账号与本次接入请求不同");
  await control.beforeEffect(); control.signal?.throwIfAborted();
  if (previous.status === "connected") return { status: "connected", connection: withConnectorConnections(home, store => store.view(store.require(previous.connection_id)), "required") };
  const { request, setup } = preparedCliRequest(home, id);
  if (request.status === "failed") reopenFailedCliAuthorization(home, id);
  const pending = startConnectorSetupSubmission(home, id, setup)!;
  try {
    return await withConnectorRequest(home, id, control.signal, signal => connectCli(home, { serviceId: setup.service_id, displayName: setup.display_name }, signal,
      async () => { await control.beforeEffect(); pending.assertCurrent(); }, completion => { pending.assertCurrent(); return pending.submit(completion); }));
  } catch (error) { pending.fail(); throw error; }
}
