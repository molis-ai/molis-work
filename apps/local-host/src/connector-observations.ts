import { ConnectorObservationStore, type ConnectorCheckObservation } from "@molis-ai/molis-work-service-connector-host";
import { withConnectorsStore } from "./connectors-store.js";
import { withConnectorConnections } from "./connector-connection-store.js";
import { afterPassedCheck } from "./connector-failure-runs.js";
import { settleConnectionNotices } from "./assistant/assistant-connection-notices.js";

export function withConnectorObservations<T>(home: string, operation: (store: ConnectorObservationStore) => T): T;
export function withConnectorObservations<T>(home: string, operation: (store: ConnectorObservationStore) => T, existingOnly: true): T | undefined;
export function withConnectorObservations<T>(home: string, operation: (store: ConnectorObservationStore) => T, existingOnly = false): T | undefined {
  return existingOnly ? withConnectorsStore(home, db => operation(new ConnectorObservationStore(db)), true)
    : withConnectorsStore(home, db => operation(new ConnectorObservationStore(db)));
}

/** The code a connection's last check carries while the token endpoint has refused its refresh (S-70, `connector-refresh-refusals.ts`). */
export const REFRESH_REFUSED = "connector.refresh_refused";
export const SEARCH_AUTH_REFUSED = "connector.web_search.needs_auth";

/**
 * A check cannot make a changed or disabled connection look current. The caller separately rechecks its authority. Every entry that
 * writes a check comes through here, so S-70 holds in this one place: while this revision's last check is a refused refresh, no other
 * check is written over it (a read that still passes on the old access token, a check that failed for another reason); only a forced
 * refresh that went through clears it (`clearsRefreshRefusal`), and reconnecting changes the revision. A check that went through also ends
 * a run of `reauth` or `unavailable` on the last call and settles its notice; a run of `denied` only a call that goes through ends, and
 * the tool listing an MCP call makes before it (`listedBeforeCall`) ends only `reauth` (ASC-58 §13.2 ⑫).
 *
 * A check that ran for the person passes `authorization`, the connection's authorization when it started: it is then held to that, so a
 * rename meanwhile (which moves `updated_at`) does not fail it (BM-1117; the user's 12-01 ruling); it is written under the current label.
 */
export function rememberConnectorCheck(home: string, id: string, value: ConnectorCheckObservation, options: { clearsRefreshRefusal?: boolean; listedBeforeCall?: boolean; authorization?: string | null } = {}): boolean {
  const current = withConnectorConnections(home, store => store.get(id), true);
  if (!current?.enabled || current.disconnected_at) return false;
  if (options.authorization === undefined ? current.updated_at !== value.revision
    : !options.authorization || withConnectorConnections(home, store => store.authorization(id), true) !== options.authorization) return false;
  value = { ...value, revision: current.updated_at };
  const ended = withConnectorObservations(home, store => {
    const { check: last, call } = store.read(id);
    if (last?.code === REFRESH_REFUSED && last.revision === value.revision && value.code !== REFRESH_REFUSED && !options.clearsRefreshRefusal) return undefined;
    store.check(id, value);
    // A check that went through ends a run of `reauth` or `unavailable` on the last call (ASC-58): the call stays, its run goes.
    const after = call && value.outcome === "connected" ? afterPassedCheck(call, options.listedBeforeCall) : call;
    if (!call?.failures || after === call) return false;
    store.call(id, after!); return true;
  });
  if (ended === undefined) return false;
  if (ended) settleConnectionNotices(home, id);
  return true;
}

/**
 * A connection just committed from an account the service named moments before (an OAuth return reads the identity before it commits):
 * that read is the connection's first check, remembered with its time, so the page shows when it was last confirmed (ASC-45, PF-A04)
 * without sending another request.
 */
export function rememberVerifiedAccount(home: string, id: string, account: { login: string; account_id?: string }): void {
  const row = withConnectorConnections(home, store => store.get(id), true);
  if (row) rememberConnectorCheck(home, id, { at: new Date().toISOString(), revision: row.updated_at, outcome: "connected", authorization: "verified", account });
}
