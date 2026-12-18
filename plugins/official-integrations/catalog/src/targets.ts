import { connectorGatewayBase, type ConnectorRequestTenant } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { oauthTenantSiteOrigin } from "@molis-ai/molis-work-plugin-sdk/oauth";
import { CatalogLiveError } from "./http.js";
import type { CatalogAuthContext } from "./types.js";

/**
 * Where an Atlassian OAuth token is sent for a site (`ConnectorRequestTenant.gateway`). It lives here, not with the request profiles, so the
 * workers that check it do not carry every service's profile.
 */
export const ATLASSIAN_GATEWAY: NonNullable<ConnectorRequestTenant["gateway"]> = { origin: "https://api.atlassian.com", path: "/ex/{service}/{cloud_id}" };

/** Cloud origins only: no URL-normalized paths, credentials, ports or look-alike suffixes. */
export function catalogCloudOrigin(raw: string, domain: "atlassian.net" | "salesforce.com"): string {
  const origin = oauthTenantSiteOrigin(domain, raw);
  if (!origin) throw new CatalogLiveError("configuration", undefined, "Invalid tenant origin");
  return origin;
}

export function atlassianBase(ctx: CatalogAuthContext, service: "jira" | "confluence"): string {
  const site = catalogCloudOrigin(ctx.extra.site_url ?? ctx.extra.site ?? "", "atlassian.net");
  if (!ctx.extra.base) return site;
  if (ctx.extra.auth_method !== "oauth" || !/^[a-zA-Z0-9-]{1,128}$/u.test(ctx.extra.cloud_id ?? "")
    || ctx.extra.base !== connectorGatewayBase(ATLASSIAN_GATEWAY, service, ctx.extra.cloud_id ?? "")) {
    throw new CatalogLiveError("configuration", undefined, "Invalid Atlassian gateway configuration");
  }
  return ctx.extra.base;
}
