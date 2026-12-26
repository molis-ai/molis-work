import { asRecord, bearer, nestedText, text } from "../../http.js";
import { get, spec, homeAccount } from "../../catalog-entry.js";

export default spec("feishu", "飞书", "chat", { key: "feishu.connection.summary" }, { key: "feishu.connection.inbound" }, {
  token_label: { key: "feishu.connection.token-label" },
  token_placeholder: "cli_…:app_secret",
  auth_help: { key: "feishu.connection.auth-help" },
  permission_host: "open.feishu.cn",
  account_id: homeAccount("/data/open_id"),
  identity: {
    request: (ctx) => get("https://open.feishu.cn/open-apis/authen/v1/user_info", bearer(ctx)),
    read: (json) => text(nestedText(asRecord(json), ["data", "name"]), nestedText(asRecord(json), ["data", "open_id"])),
  },
  source_available: false,
  feed: { async collect() { return []; } },
});
