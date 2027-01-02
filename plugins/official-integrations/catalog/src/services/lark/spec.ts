import { asRecord, bearer, nestedText, text } from "../../http.js";
import { get, spec, homeAccount } from "../../catalog-entry.js";
import { chatThings } from "../feishu-lark-things.js";

export default spec("lark", "Lark", "chat", { key: "lark.connection.summary" }, { key: "lark.connection.inbound" }, {
  token_label: { key: "lark.connection.token-label" },
  token_placeholder: "cli_…:app_secret",
  auth_help: { key: "lark.connection.auth-help" },
  permission_host: "open.larksuite.com",
  account_id: homeAccount("/data/open_id"),
  identity: {
    request: (ctx) => get("https://open.larksuite.com/open-apis/authen/v1/user_info", bearer(ctx)),
    read: (json) => text(nestedText(asRecord(json), ["data", "name"]), nestedText(asRecord(json), ["data", "open_id"])),
  },
  source_available: false,
  feed: { async collect() { return []; } },
  things: chatThings("lark"),
});
