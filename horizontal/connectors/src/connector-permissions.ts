import { CONNECTOR_MCP_PROVIDER_PREFIX } from "@molis-ai/molis-work-contracts/services/connector-host";

/** The permissions, capability prefixes and provider ids of the service connections and of the MCP tools they bring. */
export const CONNECTOR_ACCOUNT_PERMISSIONS = ["connectors:account:read"];
export const CONNECTOR_MANAGEMENT_READ = "connectors:management:read";
export const CONNECTOR_MANAGEMENT_WRITE = "connectors:management:write";
export const CONNECTOR_RECORDS_READ = "connectors:records:read";
export const EXTERNAL_MCP_PERMISSION = "mcp:external";
export const EXTERNAL_MCP_CAPABILITY_PREFIX = "mcp.external.";
export const CONNECTOR_MCP_CAPABILITY_PREFIX = "mcp.connector.";
export const connectorMcpProviderId = (connectionId: string) => CONNECTOR_MCP_PROVIDER_PREFIX + connectionId;
export const isMcpToolCapability = (capabilityId: string) =>
  capabilityId.startsWith(EXTERNAL_MCP_CAPABILITY_PREFIX) || capabilityId.startsWith(CONNECTOR_MCP_CAPABILITY_PREFIX);
export const CUSTOM_MCP_SERVICE = "mcp-bearer";
