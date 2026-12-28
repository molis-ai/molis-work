import fs from "node:fs";
import path from "node:path";
import type { RuntimeSessionHostSignals, RuntimeWorkContext } from "@molis-ai/molis-work-contracts/modules/private-work-context";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type {
  MolisWorkRuntimeConnection,
  MolisWorkRuntimeContextHost,
  RuntimePanelCatalogProvider,
  RuntimeProjectConnectionState,
} from "@molis-ai/molis-work-contracts/platform/app-host";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { readProductEnv } from "@molis-ai/molis-work-storage";
import { packagedDesktopHome } from "./active-release-profile.js";
import { homeHostUrl } from "./host-endpoint.js";
import { resolveConfiguredHome } from "./product-home.js";
export type { MolisWorkRuntimeContextHost } from "@molis-ai/molis-work-contracts/platform/app-host";

export function runtimeContextHostFromEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
  currentWorkingDirectory: string = process.cwd(),
): MolisWorkRuntimeContextHost | null {
  const signals = runtimeSessionHostSignalsFromEnvironment(environment, currentWorkingDirectory);
  if (!signals) return null;
  const packagedHome = environment === process.env && packagedDesktopHome() ? resolveConfiguredHome() : undefined;
  const resolvedHome = packagedHome ?? readProductEnv("HOME", environment);
  return {
    homeDirectory: resolvedHome,
    runtimeContext: signals.runtime_context,
    // `MOLIS_WORK_WEB_URL` first, then the Home's address file, then 4173 (resident-runtime-design §6). The default Home is looked up only for this process's own environment.
    webBaseUrl: readProductEnv("WEB_URL", environment) ?? homeHostUrl(resolvedHome ?? (environment === process.env ? resolveConfiguredHome() : undefined)),
    molisWorkSessionId: signals.molis_work_session_id,
    nativeRuntimeSessionId: signals.native_runtime_session_id,
    hostWorkContextId: readProductEnv("WORK_CONTEXT_ID", environment) || null,
    panelId: signals.surface_id,
  };
}

export function runtimeSessionHostSignalsFromEnvironment(
  environment: NodeJS.ProcessEnv = process.env,
  currentWorkingDirectory: string = process.cwd(),
): RuntimeSessionHostSignals | null {
  const runtimeId = readProductEnv("RUNTIME_ID", environment) || null;
  if (!runtimeId) return null;
  const molisWorkSessionId = readProductEnv("SESSION_ID", environment) || null;
  const hostWorkContextId = readProductEnv("WORK_CONTEXT_ID", environment) || null;
  const nativeRuntimeSessionId = stableRuntimeSessionId(runtimeId, environment);
  const workspace = environment.PWD || currentWorkingDirectory;
  return {
    runtime_id: runtimeId,
    molis_work_session_id: molisWorkSessionId,
    native_runtime_session_id: nativeRuntimeSessionId,
    surface_id: readProductEnv("PANEL_ID", environment) || null,
    runtime_context: {
      runtime_id: runtimeId,
      // A work entry the host declared routes the Session by its own id; otherwise the native runtime session does.
      // Native identity is carried separately above.
      stable_work_context_id: hostWorkContextId ?? nativeRuntimeSessionId,
      host_declares_stable: hostWorkContextId
        ? readProductEnv("WORK_CONTEXT_STABLE", environment) === "true"
        : nativeRuntimeSessionId != null,
      workspace: workspace && path.isAbsolute(workspace) ? canonicalWorkspaceContext(workspace) : null,
    },
  };
}

function stableRuntimeSessionId(runtimeId: string, environment: NodeJS.ProcessEnv): string | null {
  for (const key of externalTool(runtimeId)?.session_env ?? []) {
    const id = environment[key]?.trim();
    if (id) return id;
  }
  return null;
}

function canonicalWorkspaceContext(workspace: string): NonNullable<RuntimeWorkContext["workspace"]> {
  const normalized = path.resolve(workspace);
  try {
    return { canonical_path: fs.realpathSync.native(normalized), realpath_verified: true };
  } catch {
    return { canonical_path: normalized, realpath_verified: false };
  }
}

/** Record a terminal's late native Runtime identity in the platform's terminal records, so the terminal can be resumed with it. */
export function createRuntimePanelSessionLinker(ports: RuntimePanelCatalogProvider) {
  return async (host: MolisWorkRuntimeContextHost | null, nativeSessionId: string | null): Promise<void> => {
    const panelId = host?.panelId?.trim() || "";
    const runtimeSessionId = nativeSessionId?.trim() || "";
    if (!host || !panelId || !runtimeSessionId) return;
    await ports.withCatalog(host.homeDirectory, async catalog => {
      await catalog.aliasTerminalSession({ panel_id: panelId, runtime_id: host.runtimeContext.runtime_id, host_session_id: runtimeSessionId });
    }).catch((error: unknown) => {
      if (ports.isMissingPanel(error)) return;
      throw error;
    });
  };
}

function contextKey(context: RuntimeWorkContext): string {
  // Session and path values are opaque. No string supplied by a host represents a missing value.
  return JSON.stringify([context.runtime_id, context.stable_work_context_id, context.host_declares_stable,
    context.workspace?.canonical_path, context.workspace?.realpath_verified]);
}

/** Preserve the existing cache invalidation protocol without changing canonical bindings. */
export class RuntimeProjectConnection implements RuntimeProjectConnectionState {
  private currentConnection: MolisWorkRuntimeConnection | null = null;
  private lifetime = new AbortController();
  get signal(): AbortSignal { return this.lifetime.signal; }
  get connection(): MolisWorkRuntimeConnection | null { return this.currentConnection; }
  set connection(value: MolisWorkRuntimeConnection | null) {
    if (value !== this.currentConnection) {
      this.lifetime.abort(new ActionError("actions.conflict", "MCP project connection changed", { text_key: "workbench.mcp-access.error.rediscover" }));
      this.lifetime = new AbortController();
      this.currentConnection = value;
    }
  }
  private key: string | null;
  private refreshKey: string | null = null;

  constructor(connection: MolisWorkRuntimeConnection | null = null) {
    this.connection = connection;
    this.key = connection ? "explicit" : null;
  }

  get explicit(): boolean { return this.key === "explicit"; }

  /** Whether the connection is the one this context's calls run in, so nothing has to be restored for them. */
  holds(context: RuntimeWorkContext): boolean {
    return this.explicit || (this.connection !== null && this.key === contextKey(context));
  }

  observe(context: RuntimeWorkContext): "current" | "refresh_required" {
    if (this.explicit) return "current";
    const currentKey = contextKey(context);
    if (this.key !== currentKey) {
      const invalidated = this.connection !== null;
      this.connection = null;
      this.key = null;
      if (invalidated) this.refreshKey = currentKey;
    }
    return !this.connection && this.refreshKey === currentKey ? "refresh_required" : "current";
  }

  clear(target: RuntimeWorkContext | { deleted_project_id: string }, clearRefresh = true): void {
    if ("deleted_project_id" in target) {
      if (this.connection?.projectId !== target.deleted_project_id) return;
    } else if (this.connection && !this.holds(target)) return;
    this.connection = null;
    this.key = null;
    if (clearRefresh) this.refreshKey = null;
  }

  accept(connection: MolisWorkRuntimeConnection | null, context: RuntimeWorkContext): void {
    this.refreshKey = null;
    this.connection = connection;
    this.key = connection ? contextKey(context) : null;
  }
}
