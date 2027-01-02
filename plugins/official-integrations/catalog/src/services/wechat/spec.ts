import { asRecord, text, USER_AGENT } from "../../http.js";
import { get, spec } from "../../catalog-entry.js";
import { wechatLocales } from "../../locale-files.js";
import { serviceWords } from "../../provider-words.js";

const { saysIn: wechatSaysIn } = serviceWords("92d1dc47-57fd-4fb0-99f6-8203adc62a06", "wechat", wechatLocales);

export default spec("wechat", "WeCom", "chat", { key: "wechat.connection.summary" }, { key: "wechat.connection.inbound" }, {
  display_title: (locale) => wechatSaysIn(locale, "wechat.connection.title"),
  token_label: { key: "wechat.connection.token-label" },
  token_placeholder: "ww…:secret",
  auth_help: { key: "wechat.connection.auth-help" },
  permission_host: "qyapi.weixin.qq.com",
  identity: {
    request: () => get("https://qyapi.weixin.qq.com/cgi-bin/get_api_domain_ip", { "User-Agent": USER_AGENT }),
    read: (json) => text(asRecord(json)?.login),
  },
  source_available: false,
  feed: { async collect() { return []; } },
});
