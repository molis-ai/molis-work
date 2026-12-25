import { asRecord, bearer, text } from "../../http.js";
import { get, spec, homeAccount } from "../../catalog-entry.js";

export default spec("linkedin", "LinkedIn", "social", { key: "linkedin.connection.summary" }, { key: "linkedin.connection.inbound" }, {
  token_label: { key: "linkedin.connection.token-label" },
  token_placeholder: "AQX…",
  auth_help: { key: "linkedin.connection.auth-help" },
  permission_host: "api.linkedin.com",
  account_id: homeAccount("/sub"),
  identity: {
    request: (ctx) => get("https://api.linkedin.com/v2/userinfo", bearer(ctx)),
    read: (json) => text(asRecord(json)?.name, asRecord(json)?.email, asRecord(json)?.sub),
  },
  source_available: false,
  feed: { async collect() { return []; } },
});
