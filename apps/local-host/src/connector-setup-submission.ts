import { randomBytes } from "node:crypto";
import { assertConnectorAuthorizationPending, assertConnectorSetup, beginConnectorAuthorization, finishConnectorAuthorization, prepareInstalledCliAuthorization, type ConnectorSetupPlan } from "./connector-authorization-status.js";
import { withConnectorConnections } from "./connector-connection-store.js";
import { submitConnectorActivation } from "./connector-authorization-commit.js";
import type { ConnectorActivation } from "./connector-activation.js";

/** Shared by protected HTTP forms and protocol owners; never takes identity or permissions from a form. */
export function checkConnectorSetupSubmission(home: string, requestId: string | undefined, actual: Pick<ConnectorSetupPlan, "service_id" | "method"> & Partial<ConnectorSetupPlan>) {
  if (!requestId) return;
  const plan = assertConnectorSetup(home, requestId, actual);
  // Reauthorizing a connection that was removed meanwhile is refused; anything else the person changed on it since is theirs (SUP-02).
  if (plan.connection_id) withConnectorConnections(home, store => store.require(plan.connection_id!), "required");
}

/** Token and CLI submissions use the same cancellation gate, even though they have no OAuth state. */
export function startConnectorSetupSubmission(home: string, requestId: string | undefined, actual: Pick<ConnectorSetupPlan, "service_id" | "method"> & Partial<ConnectorSetupPlan>) {
  checkConnectorSetupSubmission(home, requestId, actual);
  if (!requestId) return undefined;
  const state = randomBytes(32).toString("base64url");
  beginConnectorAuthorization(home, state, actual.connection_id ?? "", actual.service_id, Date.now(), requestId);
  return { assertCurrent: () => assertConnectorAuthorizationPending(home, state),
    installed: () => prepareInstalledCliAuthorization(home, state),
    submit: (completion: ConnectorActivation) => submitConnectorActivation(home, state, completion),
    fail: () => finishConnectorAuthorization(home, state, "failed") };
}
