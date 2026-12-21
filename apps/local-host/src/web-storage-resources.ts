import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { CloudImClient } from "./cloud-im-client.js";
import { cloudServiceEndpoint } from "./cloud-service-endpoint.js";
import type { Server } from "node:http";
import type { HostSurfaceDriver } from "@molis-ai/molis-work-contracts/services/ui-surfaces";
import { createLocalImServer } from "./im-server.js";
import { projectOrNull } from "./catalog-lookup.js";
import { lazyBrowserHost } from "./browser/browser-host.js";
import { BrowserSiteDecisions, registerBrowserSurfaces } from "./browser/browser-surfaces.js";
import { createBrowserSurfaceDriver } from "./browser/surface-driver.js";
import { locateBrowser } from "./browser/locate.js";
import { installComputerDesk } from "./computer/computer-surfaces.js";
import { startWebProjectSchedulers } from "./web-project-schedulers.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import type { PeriodicTasks } from "./periodic-tasks.js";
import type { MolisWorkWebViewCache } from "./web-view.js";
import type { ResolvedWebBoardOptions } from "./web-types.js";
import { hostLog } from "@molis-ai/molis-work-host-base";
import { localWebActionContext } from "./local-web-actions.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-owner-permissions.js";
import type { ComputerShelf } from "./computer/computer-http.js";
import { PLATFORM_RECEIVE_STATION } from "@molis-ai/molis-work-contracts/platform/ui";
import { readStorageSpace } from "@molis-ai/molis-work-storage";

/** Shelf's public actions as the person at this computer: the computer panel's records go on the Shelf through them (PG-057). */
function homeShelf(localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects): () => ComputerShelf {
  return () => {
    const client = localHost.homeActionClient();
    let caller: ReturnType<typeof localWebActionContext> | undefined;
    const current = () => caller ??= localWebActionContext(localHost, undefined, LOCAL_OWNER_PERMISSIONS);
    return {
      admit: async input => await client.invoke(await current(), { capability_id: "shelf.items.admit", provider_id: PLATFORM_RECEIVE_STATION }, input) as { item: { item_id: string } },
      remove: async itemId => client.invoke(await current(), { capability_id: "shelf.items.delete", provider_id: PLATFORM_RECEIVE_STATION }, { item_id: itemId }),
    };
  };
}

/** Actual Web owners, registered as soon as each exists so partial initialization has the same shutdown path. */
export function createWebStorageResources(options: {
  onTeamRevoked?: () => void;
  cloudImLease?: import("./personal-auth.js").PersonalAccountLease;
  teamReadOnly?: () => boolean;
  home: string; localHost: MolisWorkLocalHost; withCatalog: LocalWebCatalogRunner; fixture: ResolvedWebBoardOptions | null;
  periodic: PeriodicTasks; webViewCache: MolisWorkWebViewCache; listening(): ReturnType<Server["address"]>;
  resources: Array<readonly [string, () => unknown]>;
}) {
  const { home, localHost, withCatalog, fixture, periodic, webViewCache, resources } = options;
  const projectSchedulers = startWebProjectSchedulers({ localHost, homeDirectory: home, withCatalog, fixture, periodic,
    changed: database => webViewCache.delete(database), onError: error => hostLog.warn("schedule", "project_schedulers_not_started", error) });
  // Stop new project rounds before waiting for all periodic tasks already in flight.
  resources.unshift(["project-schedules", () => projectSchedulers.stop()]);
  const endpoint=options.cloudImLease && cloudServiceEndpoint()?.endpoint;
  const teamId=readStorageSpace(home)?.teamId ?? undefined;
  const cloud=endpoint && options.cloudImLease
    ? new CloudImClient(home,endpoint,options.cloudImLease,teamId,options.teamReadOnly,options.onTeamRevoked) : undefined;
  const im = createLocalImServer(home, async id => {
    if (fixture && id === fixture.projectId) return { id, title: fixture.project?.display_name ?? "Molis Work",
      reference: molisWorkHostProjectReference({ projectId: id, databasePath: fixture.databasePath }) };
    return withCatalog({ homeDirectory: home }, catalog => {
      const project = projectOrNull(catalog, id);
      return project ? { id: project.project_id, title: project.display_name,
        reference: molisWorkHostProjectReference({ projectId: project.project_id, databasePath: project.database_path }) } : null;
    });
  }, localHost,cloud,Boolean(teamId));
  resources.push(["discussion", () => im.close()]);
  const browserHost = lazyBrowserHost(home, options.listening);
  resources.push(["browser", () => browserHost.current()?.close()]);
  const sites = new BrowserSiteDecisions(home), drivers = new Map<string, HostSurfaceDriver>();
  const computer = installComputerDesk(localHost, home, periodic, homeShelf(localHost));
  resources.push(["computer", () => computer.close()]);
  const projectExists = async (id: string) => Boolean(fixture && id === fixture.projectId)
    || await withCatalog({ homeDirectory: home }, catalog => projectOrNull(catalog, id) !== null);
  const unregister = registerBrowserSurfaces(localHost, {
    siteDecisions: () => sites.list(),
    driverFor: async projectId => {
      if (!sites.assistantEnabled || !locateBrowser() || !await projectExists(projectId)) return null;
      let driver = drivers.get(projectId);
      if (!driver) drivers.set(projectId, driver = createBrowserSurfaceDriver(browserHost().page(projectId), origin => sites.blocked(origin), () => sites.assistantEnabled));
      return driver;
    },
  });
  resources.push(["browser-surfaces", unregister]);
  return { im, browserHost, sites, computer, projectExists, activeScheduleCount: projectSchedulers.activeCount };
}
