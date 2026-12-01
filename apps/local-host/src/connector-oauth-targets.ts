import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { withConnectorConnections } from "./connector-connection-store.js";

/**
 * An account-level read stays current while its connection is there, enabled and connected. Another change to the connection meanwhile
 * (a rename, a disable and enable) is not the person stopping the read, and must not cost a refresh it started (BM-1117).
 */
export function oauthRefreshGuard(home: string, connectionId: string): () => void {
  const usable = () => {
    const connection = withConnectorConnections(home, store => store.require(connectionId), "required");
    if (!connection.enabled || connection.disconnected_at) throw new Error("连接已停用或断开，请重新连接");
  };
  usable();
  return usable;
}

/** An account-level reader's check that its connection is still usable, combined with its existing caller control when it has one. */
export function connectorAccountControl(home: string, connectionId: string,
  caller: { signal?: AbortSignal; beforeEffect?: () => void | Promise<void>; current?: () => void } = {}): ConnectorCallControl {
  const signal = caller.signal ?? AbortSignal.any([]), accountCurrent = oauthRefreshGuard(home, connectionId);
  const current = () => { signal.throwIfAborted(); caller.current?.(); accountCurrent(); signal.throwIfAborted(); };
  return { signal, current, beforeEffect: async () => { current(); await caller.beforeEffect?.(); current(); } };
}
