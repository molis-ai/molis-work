import { asRecord, bearer, text } from "../../http.js";
import { get, spec, homeAccount } from "../../catalog-entry.js";

export default spec("adobe", "Adobe", "design", { key: "adobe.connection.summary" }, { key: "adobe.connection.inbound" }, {
  token_label: { key: "adobe.connection.token-label" },
  token_placeholder: { key: "adobe.connection.token-placeholder" },
  auth_help: { key: "adobe.connection.auth-help" },
  permission_host: "adobelogin.com",
  account_id: homeAccount("/sub"),
  identity: {
    request: (ctx) => get("https://ims-na1.adobelogin.com/ims/userinfo/v2", bearer(ctx)),
    read: (json) => text(asRecord(json)?.email, asRecord(json)?.name, asRecord(json)?.sub),
  },
  source_available: false,
  feed: { async collect() { return []; } },
});
