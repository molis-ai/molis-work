import { readPluginRuntimeRecord } from "@molis-ai/molis-work-plugin-runtime";
import { createMcpClient } from "@molis-ai/molis-work-service-agent-host";
import { onConnectorResourcesClose, provideConnectorHost } from "@molis-ai/molis-work-service-connectors";
import { raiseConnectionNotice, settleConnectionNotices } from "./assistant/assistant-connection-notices.js";
import { activeReleaseProfile } from "./active-release-profile.js";
import { withReadOnlyHomePluginStore } from "./home-plugin-store.js";
import { builtinIntegrationDeclarations, homeIntegrationRegistry, integrationRegistryFor, syncIntegrationRegistry } from "./integration-registry.js";
import { liveObservation } from "./observation-live.js";
import { assertOAuthReturnPending, beginOAuthReturn, expiredOAuthReturn, finishOAuthReturn } from "./onboarding-sign-in.js";
import { connectionChanged } from "./periodic-tasks.js";
import { onHomePermissionRevoked } from "./permission-host.js";
import { platformChanged } from "./platform-sync-catalog.js";
import { setOffByPluginPage } from "./plugin-callers.js";
import { PREINSTALLED_LIST, isPreinstalledRecord } from "./preinstalled-packages.js";
import { installationCredentialFolders, runBackgroundWorkIn } from "./product-home.js";
import { PRODUCT_VERSION } from "./product-version.js";
import { directoryWordResolver, drawPluginText, installHostUiText } from "./ui-text-provider.js";

const mcp = createMcpClient({ privatePaths: installationCredentialFolders });

/** The one place the service connections are given what they need of the Host. The Host's entry loads it before anything asks for a connection. */
provideConnectorHost({
  integrations: {
    of: integrationRegistryFor,
    known: syncIntegrationRegistry,
    running: homeIntegrationRegistry,
    built: builtinIntegrationDeclarations,
  },
  release: {
    version: PRODUCT_VERSION,
    manifests: () => PREINSTALLED_LIST.map(({ manifest }) => manifest),
    runsOwnPackage(home, installId, pluginId) {
      const record = withReadOnlyHomePluginStore(home, db => readPluginRuntimeRecord(db, installId));
      return record?.plugin_id === pluginId && isPreinstalledRecord(record);
    },
    broker() {
      const { applicationRefs, brokerOrigin } = activeReleaseProfile().connectors;
      return { origin: brokerOrigin ?? null, services: Object.keys(applicationRefs) };
    },
  },
  text: { install: installHostUiText, words: reader => directoryWordResolver(reader), plugin: drawPluginText, background: runBackgroundWorkIn },
  signInReturns: { begin: beginOAuthReturn, assertPending: assertOAuthReturnPending, finish: finishOAuthReturn, expired: expiredOAuthReturn },
  mcp,
  onPermissionRevoked: onHomePermissionRevoked,
  observation: liveObservation,
  notices: { raise: raiseConnectionNotice, settle: settleConnectionNotices },
  tellPlugins: connectionChanged,
  tellPages: home => platformChanged(home, "connections"),
  setOffByPluginPage,
});
onConnectorResourcesClose(home => mcp.closeHome(home));
