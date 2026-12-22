import type { PartitionLibrary } from "@molis-ai/molis-work-storage";

type Reader = Pick<PartitionLibrary["reader"], "prepare">;

const hasTable = (reader: Reader, name: string): boolean =>
  Boolean(reader.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));

/**
 * Whether an external MCP server is switched on, read in the caller's open `home.db` (`P1-04`): a connected, enabled MCP connection of the
 * Home, or a server whose tools were last listed in the project. A Home without these tables has none, and none is made.
 */
export function mcpServerEnabled(reader: Reader, serverId: string, projectId?: string): boolean {
  if (hasTable(reader, "connector_connections") && reader.prepare(
    "SELECT 1 FROM connector_connections WHERE connection_id = ? AND auth_method = 'mcp' AND enabled = 1 AND removed_at IS NULL AND disconnected_at IS NULL",
  ).get(serverId)) return true;
  if (projectId === undefined || !hasTable(reader, "outbound_mcp_state")) return false;
  const rows = reader.prepare("SELECT payload_json FROM outbound_mcp_state WHERE kind = 'external_seen' AND project_id = ?")
    .all(projectId) as Array<{ payload_json?: unknown }>;
  for (const row of rows) {
    if (typeof row.payload_json !== "string") continue;
    try {
      const parsed = JSON.parse(row.payload_json) as { tools?: Array<{ server?: unknown }> };
      if (Array.isArray(parsed.tools) && parsed.tools.some(tool => tool?.server === serverId)) return true;
    } catch { /* ignore malformed row */ }
  }
  return false;
}
