// What the product takes from the Host: the desktop, the command line, the MCP entry and their packing. What only a test or a bench takes is in `testing.ts`.
// One name is no product's: `BUILTIN_PLUGIN_IDS`, which the first-screen measurement loads by path from whichever checkout it measures.
import "./connector-host.js";
import "./model-host.js";
export { runtimeContextHostFromEnvironment, type MolisWorkRuntimeContextHost } from "./runtime-context.js";
export { resolveWebControlToken, WEB_CONTROL_TOKEN_RELATIVE_PATH } from "./web-control-token.js";
export { hostInstaller } from "./host-installer.js";
export { resolveConfiguredHome, lastUsedLocale } from "./product-home.js";
export {
  createMcpResidentStarter, type EnsureMcpResidentHost, finishMcpWebStartup, reportMcpWebStartupFailure, watchMcpWebStartup,
} from "./mcp-resident-start.js";
export { releaseProfile } from "./release-profile.js";
export { DEFAULT_WEB_LOCALE, resolveWebLocale } from "./web-locale.js";
export { createLocalHostWorkbenchRenderer } from "./workbench-renderer.js";
export { BUILTIN_PLUGIN_IDS } from "./plugin-registry.js";
export { MolisWorkProjectCatalog, type MolisWorkProjectCatalogOptions } from "./project-catalog.js";
export { runLocalPluginInstall } from "./plugin-install-actions.js";
export { tightenServedCss } from "./served-page-text.js";
export { MCP_TOOLS } from "./mcp-authority.js";
export { MolisWorkLocalHost } from "./project-host.js";
export { runLocalPluginDevelopment } from "./local-plugin-development.js";
export { createLocalWebCoreFactory, createLocalWebServerFactory } from "./web-server.js";
export type { WebServerOptions } from "./web-routing.js";
export type { SpaceWebSurface } from "./space-web-context.js";
export { createLocalUninstallService } from "./web-runtime-settings.js";
export { LocalMcpServer, type MolisWorkMcpAudience, type MolisWorkMcpToolCallContext } from "./mcp-server.js";
export { runLocalCli, workAssetsForCli } from "./cli-host.js";
export { LocalActionGatewayClient } from "./action-gateway.js";
export { continuityLocales, installHostUiText } from "./ui-text-provider.js";
export { reportSqliteVersion } from "./navigation-pins-store.js";
export { TERMINAL_RUNTIMES, terminalRuntimeRecipe } from "./terminal-launch.js";
export { singleHomeWebServer } from "./single-home-web-server.js";
export { restoreWorkAssets, readRestoredAssets } from "./work-assets.js";
export { homeHostUrl, HOST_CANDIDATE_PORTS, HOST_PORT_SPAN, isLoopbackPortAvailable, selectAvailableHostPort } from "./host-endpoint.js";
