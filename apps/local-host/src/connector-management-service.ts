import { assertConnectorUse, connectionGrant, grantConnectorUse } from "./connector-use.js";
import { homePermissionServiceNow } from "./home-side.js";
import type { PermissionCaller } from "@molis-ai/molis-work-contracts/platform/permissions";
import { withConnectorConnections } from "./connector-connection-store.js";
import { withConnectorProtocols } from "./connector-protocol-store.js";
import { cancelConnectorAuthorizationsForConnection } from "./connector-authorization-status.js";
import { connectionChanged } from "./connection-change-events.js";

/** Shared by the protected settings routes and authorized management actions. No service-side logout is implied. */
export function controlConnectorConnection(home: string, id: string, action: "enable" | "disable" | "remove" | "disconnect", person?: PermissionCaller) {
  withConnectorConnections(home, store => store.require(id), "required");
  const grant = connectionGrant(home, id);
  if (action === "enable" && !person) assertConnectorUse(home, id);
  if (action !== "enable") {
    cancelConnectorAuthorizationsForConnection(home, id);
    withConnectorProtocols(home, store => store.discardConnectionSessions(id));
  }
  const connection = withConnectorConnections(home, store => {
    if (action === "remove") { store.remove(id); return null; }
    return store.view(action === "disconnect" ? store.disconnect(id) : store.setEnabled(id, action === "enable"));
  });
  if (action === "remove") withConnectorProtocols(home, store => store.remove(id));
  if (grant && person) {
    if (action === "enable" && grant.effect === "deny") grantConnectorUse(home, id, person);
    if (action !== "enable" && grant.effect === "allow") homePermissionServiceNow(home)!.revokeNow(person, grant.grantId);
  }
  connectionChanged(home, id);
  return { connection_id: id, connection, removed: action === "remove", service_authorization_revoked: false };
}
