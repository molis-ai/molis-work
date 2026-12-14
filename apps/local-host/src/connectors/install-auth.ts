import { isIP } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { type PluginManifest, pluginErrors } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginAuthMethodDeclaration, PluginRemoteMcpMethodDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-integrations";
import { oauthPublicHostName } from "@molis-ai/molis-work-plugin-sdk/oauth";
import { createFileSecretStore, runWithMolisWorkHome } from "@molis-ai/molis-work-storage";
import { PLATFORM_PLUGIN_REGISTRATIONS } from "../plugin-registry.js";
import { publicAddress } from "../public-https.js";

export const OAUTH_CALLBACK = "/api/settings/connectors/methods/oauth/callback";
export const MCP_CALLBACK = "/api/settings/connectors/methods/mcp/callback";

export function mcpOAuthOrigins(method: PluginRemoteMcpMethodDeclaration): readonly string[] {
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

// C-06: a program name alone cannot authorize different arguments, destinations or a different child environment.
function pinnedLaunch(method: PluginAuthMethodDeclaration): boolean {
  return PLATFORM_PLUGIN_REGISTRATIONS.some(({ manifest }) => manifest.connection_services?.some(service =>
    service.auth.methods.some(candidate => candidate.kind === method.kind && isDeepStrictEqual(candidate, method))));
}

/** The same declarations are checked at preview and attachment. The confirmed package digest fixes their contents. */
export function installedAuthPins(manifest: PluginManifest) {
  return (manifest.connection_services ?? []).flatMap(service => service.auth.methods.flatMap(method => {
    const { service_id } = service;
    const originOf = (url: string) => publicOrigin(url, service_id);
    const callback = (path: string, host = "<local-host>") => `http://${host}:<port>${path}`;
    if (method.kind === "oauth") {
      if (service.tenant || method.keep?.length || (method.grant === "authorization_code" && (method.pkce !== "S256" || method.quirks?.omit_token_params?.includes("redirect_uri")))) {
        throw pluginErrors.declaration_invalid(`连接服务 ${service_id} 的 OAuth 必须固定源站、不得提取令牌响应字段，且回调流程必须使用 S256`);
      }
      const registered = method.callback;
      if (registered && (registered.path !== `/api/settings/connectors/${service_id}/oauth/callback` || registered.path === OAUTH_CALLBACK || registered.project)) {
        throw pluginErrors.declaration_invalid(`连接服务 ${service_id} 只能登记自己在设置页的固定 OAuth 回调路径`);
      }
      const endpoints = [method.authorize_url, method.device_authorization_url, method.token_url, method.refresh_url, method.issuer]
        .filter((url): url is string => url !== undefined);
      for (const endpoint of endpoints) originOf(endpoint);
      const addresses = [...new Set([...endpoints, ...(service.origins ?? []).map(originOf), ...(service.account_origins ?? []).map(originOf),
        ...(method.grant === "authorization_code" ? [callback(registered?.path ?? OAUTH_CALLBACK, registered?.host)] : [])])];
      return [{ service_id, method: `OAuth · ${method.grant}`, addresses }];
    }
    if (method.kind === "cli") {
      if (!pinnedLaunch(method)) throw pluginErrors.declaration_invalid("Command-line sign-in must match a method shipped with this build",
        undefined, { key: "workbench.connector-methods.cli-unpinned" });
      const commands = [method.login, method.setup, method.version, method.identity, method.read, ...method.account.map(shape => shape.follow_up?.args), method.api?.args];
      const addresses = [
        ...commands.flatMap(args => args ? [[method.binary, ...args].join(" ")] : []),
        ...Object.entries(method.environment ?? {}).map(([key, value]) => key + "=" + value),
        ...method.login_environment?.map(field => field.name) ?? [],
        ...method.api ? [method.api.origin, ...method.api.paths, method.api.params] : [],
        ...method.powershell_module ? [method.powershell_module] : [],
      ];
      return [{ service_id, method: "cli", addresses }];
    }
    if (method.kind !== "mcp") return [];
    if ("stdio" in method) {
      if (!pinnedLaunch(method)) throw pluginErrors.declaration_invalid(`连接服务 ${service_id} 只能使用宿主自带并锁定的 MCP 程序和启动参数`);
      const { package: name, entry, args } = method.stdio;
      return [{ service_id, method: "stdio", addresses: [[`${name}/${entry}`, ...args].join(" "), method.endpoint] }];
    }
    const local = "loopback" in method && method.loopback ? [{ service_id, method: "loopback", addresses: [method.loopback] }] : [];
    if (!("endpoint" in method)) return local;
    const origin = originOf(method.endpoint);
    const origins = [...new Set(mcpOAuthOrigins(method).map(originOf))].filter(candidate => candidate !== origin);
    const addresses = [method.endpoint, ...origins,
      ...(method.auth === "oauth" || method.auth === "either" ? [callback(MCP_CALLBACK)] : [])];
    return [...local, { service_id, method: `MCP · ${method.auth}`, addresses }];
  }));
}

export function assertConnectorCredentialVault(home: string): void {
  const { kind } = runWithMolisWorkHome(home, () => createFileSecretStore().backend());
  if (kind !== "keychain+aes-gcm" && !(process.env.NODE_ENV === "test" && kind === "aes-gcm-file")) {
    throw pluginErrors.declaration_invalid("服务授权需要启用操作系统钥匙串");
  }
}
