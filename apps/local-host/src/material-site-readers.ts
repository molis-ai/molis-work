import type { MaterialSiteReader } from "@molis-ai/molis-work-service-materials";
import { homeIntegrationRegistry } from "./integration-registry.js";
import { onHomePermissionRevoked } from "./permission-host.js";

/** The site readers installed in a Home's partition, as `readMaterialSource` borrows one for a page. */
export function homeSiteReaders(home: string, partitionId?: string): (hostname: string) => Promise<MaterialSiteReader | undefined> {
  return async hostname => {
    const site = (await homeIntegrationRegistry(home)).siteReader(hostname, partitionId);
    return site && { ...site, onPermissionRevoked: changed => onHomePermissionRevoked(home, changed) };
  };
}
