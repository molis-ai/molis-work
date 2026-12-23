import { mkdirSync, writeFileSync } from "node:fs";
import plugin from "./index.mjs";

const dictionaries = {
  zh: {
    "pierpost.name": "Pierpost",
    "pierpost.read": "读取最新港口公告",
    "pierpost.summary": "从所选的 Pierpost 账号读取最新港口公告。",
    "pierpost.token": "访问令牌",
    "pierpost.example": "这是示例页面。示例服务没有真实公告，请勿输入真实令牌。",
  },
  en: {
    "pierpost.name": "Pierpost",
    "pierpost.read": "Read the current notice",
    "pierpost.summary": "Read the current harbor notice from the selected Pierpost account.",
    "pierpost.token": "Access token",
    "pierpost.example": "This sample service has no live notices. Do not enter a real token.",
  },
  ja: {
    "pierpost.name": "Pierpost",
    "pierpost.read": "最新の港湾情報を読む",
    "pierpost.summary": "選択した Pierpost アカウントから最新の港湾情報を取得します。",
    "pierpost.token": "アクセストークン",
    "pierpost.example": "このサンプルには実際の港湾情報はありません。本物のトークンは入力しないでください。",
  },
};

function writeJson(path, data) {
  writeFileSync(new URL(path, import.meta.url), JSON.stringify(data, null, 2) + "\n", "utf8");
}

writeJson("./manifest.json", plugin.manifest);
mkdirSync(new URL("./locales/", import.meta.url), { recursive: true });
for (const locale of plugin.manifest.ui.locales.available) {
  writeJson("./locales/" + locale + ".json", {
    format_version: 1,
    owner: plugin.manifest.plugin_uuid,
    locale,
    messages: dictionaries[locale],
  });
}
