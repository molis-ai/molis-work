import { asRecord, bearer, nestedText, text } from "../../http.js";
import { get, spec, homeAccount } from "../../catalog-entry.js";
import { chatThings } from "../feishu-lark-things.js";
import { feishuLocales } from "../../locale-files.js";
import { serviceWords } from "../../provider-words.js";

const { saysIn: feishuSaysIn } = serviceWords("072ad8de-ad8e-47cc-aed1-c498d7817487", "feishu", feishuLocales);

export default spec("feishu", "Feishu", "chat", { key: "feishu.connection.summary" }, { key: "feishu.connection.inbound" }, {
  display_title: (locale) => feishuSaysIn(locale, "feishu.connection.title"),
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
  things: chatThings("feishu"),
});
