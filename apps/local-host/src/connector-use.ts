import { capability, isDirectHuman, type PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { homePermissionServiceNow } from "./home-side.js";

/** An individual connection, never a tool grant or permission for a server to access local resources. */
const use = (id: string) => capability.tool("connection-use:" + id);
export const connectionGrant = (home: string, id: string) => homePermissionServiceNow(home)?.homeGrant("human", use(id));

export function assertConnectorUse(home: string, id: string) {
  if (connectionGrant(home, id)?.effect === "deny") throw connectorErrors["connector.connection.invalid"]("这条连接的授权已撤销");
}

/** Called only after the settings request's one-use state was accepted, or an explicit local re-enable. */
export function grantConnectorUse(home: string, id: string, caller: PermissionCaller) {
  const service = homePermissionServiceNow(home);
  if (!service || !isDirectHuman(caller) || caller.project_id !== null) throw connectorErrors["connector.connection.invalid"]("请从本机设置重新连接");
  return service.recordActionGrantNow(caller, { scope: { kind: "home" }, subjectKey: "human", capability: use(id), source: "ui_toggle" });
}
