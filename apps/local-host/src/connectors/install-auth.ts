import { isIP } from "node:net";
import { type PluginManifest, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginMcpMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { oauthPublicHostName } from "@molis-ai/molis-work-plugin-sdk/oauth";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { publicAddress } from "../public-https.js";

export const OAUTH_CALLBACK = "/api/settings/connectors/methods/oauth/callback";
export const MCP_CALLBACK = "/api/settings/connectors/methods/mcp/callback";

export function mcpOAuthOrigins(method: PluginMcpMethodDeclaration): readonly string[] {
  return method.oauth_origins?.length ? method.oauth_origins : [new URL(method.endpoint).origin];
}

function publicOrigin(address: string, service: string): string {
  // The SDK already validates endpoint templates. Here the origin must also be fixed at install.
  const url = URL.parse(address);
  const host = url?.hostname.replace(/^\[|\]$/gu, "") ?? "";
  if (!url || url.protocol !== "https:" || url.username || url.password || (isIP(host) ? !publicAddress(host) : !oauthPublicHostName(host))) {
    throw pluginErrors.declaration_invalid(`连接服务 ${service} 的授权地址必须固定在公开的 HTTPS 源站`);
  }
  return url.origin;
}

/** The same declarations are checked at preview and attachment. The confirmed package digest fixes their contents. */
export function installedAuthPins(manifest: PluginManifest) {
  return (manifest.connection_services ?? []).flatMap(service => service.auth.methods.flatMap(method => {
    const { service_id } = service;
    const originOf = (url: string) => publicOrigin(url, service_id);
    const callback = (path: string) => `http://<local-host>:<port>${path}`;
    if (method.kind === "oauth") {
      if (service.tenant || method.keep?.length || (method.grant === "authorization_code" && (method.pkce !== "S256" || method.quirks?.omit_token_params?.includes("redirect_uri")))) {
        throw pluginErrors.declaration_invalid(`连接服务 ${service_id} 的 OAuth 必须固定源站、不得提取令牌响应字段，且回调流程必须使用 S256`);
      }
      const endpoints = [method.authorize_url, method.device_authorization_url, method.token_url, method.refresh_url, method.issuer]
        .filter((url): url is string => url !== undefined);
      for (const endpoint of endpoints) originOf(endpoint);
      const addresses = [...new Set([...endpoints, ...(service.origins ?? []).map(originOf), ...(service.account_origins ?? []).map(originOf),
        ...(method.grant === "authorization_code" ? [callback(OAUTH_CALLBACK)] : [])])];
      return [{ service_id, method: `OAuth · ${method.grant}`, addresses }];
    }
    if (method.kind === "mcp" && "endpoint" in method) {
      const origin = originOf(method.endpoint);
      const origins = [...new Set(mcpOAuthOrigins(method).map(originOf))].filter(candidate => candidate !== origin);
      const addresses = [method.endpoint, ...origins,
        ...(method.auth === "oauth" || method.auth === "either" ? [callback(MCP_CALLBACK)] : [])];
      return [{ service_id, method: `MCP · ${method.auth}`, addresses }];
    }
    return [];
  }));
}

export function assertInstalledCredentialVault(home: string): void {
  const { kind } = runWithMolisWorkHome(home, () => createFileSecretStore().backend());
  if (kind !== "keychain+aes-gcm" && !(process.env.NODE_ENV === "test" && kind === "aes-gcm-file")) {
    throw pluginErrors.declaration_invalid("外装连接器授权需要启用操作系统钥匙串");
  }
}
