import { randomUUID } from "node:crypto";
import type { ConnectorCallControl, ConnectorDriver, ConnectorHostApi, SourceAccountClient } from "@molis-ai/molis-work-contracts/services/connector-host";

/** Explicit control for a standalone provider/credential fixture; Runtime authorization is exercised by the real-platform cases. */
export function connectorControl(input: { signal?: AbortSignal; current?: () => void; beforeEffect?: () => void | Promise<void>; account?: SourceAccountClient } = {}): ConnectorCallControl {
  const signal = input.signal ?? AbortSignal.any([]);
  const current = () => { signal.throwIfAborted(); input.current?.(); signal.throwIfAborted(); };
  return { signal, current, beforeEffect: async () => { current(); await input.beforeEffect?.(); current(); }, ...(input.account ? { account: input.account } : {}) };
}

/** What a listener reads a pull through, over one driver as the platform calls it: `invoke` polls the driver with the caller's control. */
export function driverConnector(driver: ConnectorDriver, account?: (control: ConnectorCallControl) => SourceAccountClient): ConnectorHostApi {
  const unused = (): never => { throw new Error("this fixture only pulls"); };
  return {
    registerDriver: unused, connect: unused, test: unused, revoke: unused,
    async invoke(input, control) {
      const boundControl = account && !control.account ? { ...control, account: account(control) } : control;
      const started_at = new Date().toISOString(), result = await driver.poll({ cursor: structuredClone(input.cursor), intent: { ...input.intent } }, boundControl);
      return { receipt_id: `connector-receipt-${randomUUID()}`, connection_id: input.connection_id, driver_id: driver.driver_id, started_at, completed_at: new Date().toISOString(), result };
    },
  };
}
