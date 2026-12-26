import { asRecord, bearer, text } from "../../http.js";
import { get, spec, homeAccount } from "../../catalog-entry.js";

export default spec("bitbucket", "Bitbucket", "code", { key: "bitbucket.connection.summary" }, { key: "bitbucket.connection.inbound" }, {
  token_label: { key: "bitbucket.connection.token-label" },
  token_placeholder: { key: "bitbucket.connection.token-placeholder" },
  auth_help: { key: "bitbucket.connection.auth-help" },
  permission_host: "api.bitbucket.org",
  account_id: homeAccount("/account_id", "/uuid"),
  identity: {
    request: (ctx) => get("https://api.bitbucket.org/2.0/user", bearer(ctx)),
    read: (json) => text(asRecord(json)?.display_name, asRecord(json)?.username),
  },
  source_available: false,
  feed: { async collect() { return []; } },
});
