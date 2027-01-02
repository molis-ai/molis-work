import type { WebSearchSourceView } from "@molis-ai/molis-work-contracts/services/web-search";

// Pure, DOM-independent settings form and authorization monitor helpers shared between browser settings controllers
// (bundled into settings scripts) and Node tests (exported via `@molis-ai/molis-work-app-workbench/testing`).

/** Use the same account and source labels on first render and after a change in another window. */
export function webSearchSourceLabel(source: WebSearchSourceView, text: (key: string, args?: Record<string, string>) => string) {
  if (source.kind === "builtin") return text(source.state === "quota_exhausted"
    ? "workbench.connection-lines.builtin-search-used-up" : "workbench.connection-lines.builtin-search");
  const name = source.account_label
    ? text("workbench.connection-lines.source-account", { source: source.title, account: source.account_label }) : source.title;
  return source.state === "needs_attention" ? text("workbench.connection-lines.source-attention", { source: name }) : name;
}

// ---- Remote MCP connector replacement & authorization polling (spec assistant-service-connections §13.2, ASC-59) ------------

type ConnectorSwitchReport = {
  results?: Array<{ provider_id?: unknown; switched?: unknown[]; refused?: Array<{ usage_id?: unknown; code?: unknown }> }>;
  failed?: Array<{ provider_id?: unknown; code?: unknown }>;
};

/**
 * How a switch went, against the usages read before it: how many moved, and each usage that did not with the stable code of why
 * (the page words it). A usage its consumer refused takes that refusal's code; one whose consumer failed as a whole takes the
 * consumer's; one no consumer answered for (it reports usages but declares no switch) gets "" and the page's general advice.
 */
export function connectorSwitchLeft(
  report: ConnectorSwitchReport,
  usages: ReadonlyArray<{ usage_id: string; title: string; source?: { provider_id?: string } }>,
): { switched: number; left: Array<{ title: string; code: string }> } {
  const results = report?.results || [], failed = report?.failed || [];
  const switched = results.reduce((total, result) => total + (result.switched?.length || 0), 0), left: Array<{ title: string; code: string }> = [];
  for (const usage of usages) {
    const provider = usage.source?.provider_id, own = results.filter(result => result.provider_id === provider);
    if (own.some(result => result.switched?.includes(usage.usage_id))) continue;
    const code = own.flatMap(result => result.refused || []).find(entry => entry.usage_id === usage.usage_id)?.code ?? failed.find(entry => entry.provider_id === provider)?.code;
    left.push({ title: usage.title, code: typeof code === "string" ? code : "" });
  }
  return { switched, left };
}

/** DOM-independent state controller used by the settings client. */
export function createConnectorAuthorizationMonitor(ports: {
  read(): Promise<"prepared" | "pending" | "connected" | "cancelled" | "failed" | "expired">;
  connected(): Promise<void>;
  ended(status: "prepared" | "cancelled" | "failed" | "expired"): void;
  refreshFailed(error: unknown): void;
  alive(): boolean;
  expires: number;
  now(): number;
  schedule(run: () => void, ms: number): ReturnType<typeof setTimeout>;
  unschedule(timer: ReturnType<typeof setTimeout>): void;
}) {
  let stopped = false, checking = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const controller = {
    stop() { stopped = true; if (timer !== undefined) ports.unschedule(timer); },
    async check() {
      if (stopped || checking || !ports.alive()) return;
      if (timer !== undefined) ports.unschedule(timer);
      checking = true;
      let status: Awaited<ReturnType<typeof ports.read>> = "pending";
      try { status = await ports.read(); }
      catch { /* A temporary read failure preserves the pending attempt. */ }
      finally { checking = false; }
      if (stopped || !ports.alive()) return;
      if (status === "connected") {
        controller.stop();
        try { await ports.connected(); } catch (error) { ports.refreshFailed(error); }
        return;
      }
      if (status !== "pending") { controller.stop(); ports.ended(status); return; }
      // The tab may have been suspended after the service recorded a result but before we read it.
      if (ports.now() > ports.expires) { controller.stop(); ports.ended("expired"); return; }
      timer = ports.schedule(() => { void controller.check(); }, 1800);
    },
  };
  timer = ports.schedule(() => { void controller.check(); }, 1200);
  return controller;
}
