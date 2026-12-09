import { assertConnectorUse } from "./connector-use.js";
import type { ConnectorCallControl } from "@molis-ai/molis-work-contracts/services/connector-host";
import { withConnectorConnections } from "./connector-connection-store.js";

/**
 * The authorization a call started on (`ConnectorConnectionStore.authorization`): it moves when the person authorizes the connection again
 * or disconnects it, and not when they rename, disable or enable it or a refresh rotates its tokens. Shared by account reads and by the
 * OAuth refresh write-back, so both are overtaken by the same changes and nothing else (C-09, S-95, BM-1117).
 */
export function connectionAuthorization(home: string, connectionId: string): string | null {
  return withConnectorConnections(home, store => store.authorization(connectionId), true) ?? null;
}

/**
 * An account-level read stays current while its connection is there, enabled, connected and on the authorization it started with. A
 * disconnect, or a new token or grant (even one that reconnects it), is the person withdrawing what the read used; a rename or a disable and
 * enable is not, and must not cost a refresh it started (BM-1117).
 */
export function oauthRefreshGuard(home: string, connectionId: string): () => void {
  const started = connectionAuthorization(home, connectionId);
  const usable = () => {
    const connection = withConnectorConnections(home, store => store.require(connectionId), "required");
    if (!connection.enabled || connection.disconnected_at) throw new Error("连接已停用或断开，请重新连接");
    if (connectionAuthorization(home, connectionId) !== started) throw new Error("连接在使用期间已重新授权或断开，请重试");
  };
  usable();
  return usable;
}

/** An account-level reader's check that its connection is still usable, combined with its existing caller control when it has one. */
export function connectorAccountControl(home: string, connectionId: string,
  caller: { signal?: AbortSignal; beforeEffect?: () => void | Promise<void>; current?: () => void } = {}): ConnectorCallControl {
  const signal = caller.signal ?? AbortSignal.any([]), accountCurrent = oauthRefreshGuard(home, connectionId);
  const current = () => { signal.throwIfAborted(); caller.current?.(); assertConnectorUse(home, connectionId); accountCurrent(); signal.throwIfAborted(); };
  return { signal, current, beforeEffect: async () => { current(); await caller.beforeEffect?.(); current(); } };
}
