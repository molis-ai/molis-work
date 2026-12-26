import { asRecord, text, USER_AGENT } from "../../http.js";
import { get, spec } from "../../catalog-entry.js";

export default spec("wechat", "企业微信", "chat", { key: "wechat.connection.summary" }, { key: "wechat.connection.inbound" }, {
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
