import { mountSessionsSurface, type SessionNavigation } from "./client.js";
import { createSessionsScopeSheet, type ScopeTabId } from "./scope-sheet.js";

interface SessionsHost extends SessionNavigation {
  readonly root: HTMLElement;
  readonly mountPluginClient?: (root: HTMLElement) => {signal: AbortSignal} | null;
  readonly showToast?: (message: string, isError?: boolean) => void;
}

declare global {
  var molisOpenSessionsScope: ((tab?: ScopeTabId, options?: { overlay?: boolean }) => Promise<void>) | undefined;
}

const scopeSheet = createSessionsScopeSheet();

globalThis.molisWorkbenchPluginFactories ||= {};
globalThis.molisWorkbenchPluginFactories.sessions = (host: SessionsHost) => {
  mountSessionsSurface(host.root, scopeSheet, host.showToast, host.mountPluginClient?.(host.root)?.signal, host);
};
globalThis.molisOpenSessionsScope = (tab = "tools", options = {}) => scopeSheet.open(tab, options);
