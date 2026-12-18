import { CatalogLiveError } from "../../http.js";
import { spec } from "../../catalog-entry.js";

export default spec("loom", "Loom", "work", { key: "loom.connection.summary" }, { key: "loom.connection.inbound" }, {
  token_label: "", token_placeholder: "", auth_help: { key: "loom.connection.auth-help" },
  permission_host: "mcp.atlassian.com", source_available: false,
  identity: { request() { throw new CatalogLiveError("configuration", undefined, "Loom requires the Rovo connector", undefined, "catalog.error.loom-connection"); }, read() { return ""; } },
  feed: { async collect() { return []; } },
});
