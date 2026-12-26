import { asRecord, text, USER_AGENT } from "../../http.js";
import { get, spec, homeAccount } from "../../catalog-entry.js";

export default spec("figma", "Figma", "design", { key: "figma.connection.summary" }, { key: "figma.connection.inbound" }, {
  token_label: { key: "figma.connection.token-label" },
  token_placeholder: { key: "figma.connection.token-placeholder" },
  auth_help: { key: "figma.connection.auth-help" },
  permission_host: "api.figma.com",
  account_id: homeAccount("/id"),
  identity: {
    request: (ctx) => get("https://api.figma.com/v1/me", { "X-Figma-Token": ctx.accessToken, "User-Agent": USER_AGENT }),
    read: (json) => text(asRecord(json)?.handle, asRecord(json)?.email),
  },
  source_available: false,
  feed: { async collect() { return []; } },
});
