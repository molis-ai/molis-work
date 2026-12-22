import {
  createLocalUninstallService,
  LocalMcpServer,
  MolisWorkProjectCatalog,
  type EnsureMcpResidentHost,
  type MolisWorkLocalHost,
  type MolisWorkMcpAudience,
  type MolisWorkProjectCatalogOptions,
  type MolisWorkUninstallServiceOptions,
} from "@molis-ai/molis-work-app-local-host";
import type { MolisWorkRuntimeConnection, MolisWorkRuntimeContextHost } from "@molis-ai/molis-work-contracts/platform/app-host";

/** Open the one Host catalog with the current desktop platform adapters. */
export function openMolisWorkProjectCatalog(options: MolisWorkProjectCatalogOptions = {}): Promise<MolisWorkProjectCatalog> {
  return MolisWorkProjectCatalog.open(options);
}

export async function withMolisWorkProjectCatalog<T>(
  options: MolisWorkProjectCatalogOptions,
  operation: (catalog: MolisWorkProjectCatalog) => T | Promise<T>,
): Promise<T> {
  const catalog = await openMolisWorkProjectCatalog(options);
  try { return await operation(catalog); } finally { catalog.close(); }
}

/** Supply the desktop Catalog adapter while the Host owns MCP resource lifecycle. */
export class MolisWorkServer extends LocalMcpServer {
  constructor(audience?: MolisWorkMcpAudience | null, connection?: MolisWorkRuntimeConnection | null,
    runtimeHost?: MolisWorkRuntimeContextHost | null, localHost?: MolisWorkLocalHost, actionServiceUrl?: string, ensureResident?: EnsureMcpResidentHost) {
    super(withMolisWorkProjectCatalog, audience, connection, runtimeHost, localHost, actionServiceUrl, ensureResident);
  }
}

export function createDesktopUninstallService(options: Omit<MolisWorkUninstallServiceOptions, "projects"> = {}) {
  return createLocalUninstallService(options, withMolisWorkProjectCatalog);
}
