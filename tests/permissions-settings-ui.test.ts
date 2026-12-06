import assert from "node:assert/strict";
import test from "node:test";
import { installHostUiText, runWithLocale } from "@molis-ai/molis-work-app-local-host";
import { renderAuthorizationSettings, AUTHORIZATION_SETTINGS_CLIENT, AUTHORIZATION_SETTINGS_STYLES } from "../apps/workbench/dist/settings-authorizations.js";
import { renderPersonalCrossSpaceSection, PERSONAL_CROSS_SPACE_CLIENT_SCRIPT } from "../apps/workbench/dist/settings-personal-cross-space.js";
import { renderAssistantPreferenceForms } from "../apps/workbench/dist/settings-assistant-preference-forms.js";

installHostUiText();

const projects = [
  { project_id: "personal", display_name: "Personal" },
  { project_id: "proj-alpha", display_name: "Alpha Redesign" },
];

test("U-LINE Permissions & Allowances renders single tabless page with Drafts A-D across zh/en/ja", () => {
  for (const [locale, expected] of [
    ["zh", { title: "权限与放行", askMe: "先问我的事", past: "过去的审批", empty: "还没有长期放行的事", floor: "密码、钥匙串和系统设置" }],
    ["en", { title: "Permissions & Allowances", askMe: "Ask me first", past: "Past approvals", empty: "Nothing allowed long-term yet", floor: "Passwords, the keychain, and system settings" }],
    ["ja", { title: "権限と許可", askMe: "先に確認すること", past: "過去の承認", empty: "長期的に許可した内容はありません", floor: "パスワード、キーチェーン、システム設定" }],
  ] as const) {
    const html = runWithLocale(locale, () => renderAuthorizationSettings(projects, "proj-alpha", true));
    assert.ok(html.includes("data-authorization-settings"), locale);
    assert.ok(!html.includes("data-authorization-view="), locale + ": no legacy 3-tab view bar");
    assert.ok(html.includes("data-authorization-scope-bar"), locale + ": 4-way scope bar");
    assert.ok(html.includes("data-authorization-project"), locale + ": compact scope/project dropdown");
    assert.ok(html.includes("data-authorization-summary"), locale + ": origin summary bar");
    assert.ok(html.includes("data-authorization-origin"), locale + ": origin filter");
    assert.ok(html.includes("data-authorization-empty"), locale + ": Draft D dashed empty box");
    assert.ok(html.includes("data-authorization-rule-form"), locale + ": Draft A Ask-me-first section");
    assert.ok(!html.includes('name="reason"'), locale + ": User 12-06 no mandatory reason box");
    assert.ok(html.includes("data-authorization-reviews-disclosure"), locale + ": Draft B bottom read-only past approvals disclosure");
    assert.ok(html.includes(expected.askMe), locale + ": askMe");
    assert.ok(html.includes(expected.past), locale + ": past");
    assert.ok(html.includes(expected.empty), locale + ": empty");
    assert.ok(html.includes(expected.floor), locale + ": C-07/C-02 floor footer");
  }
  assert.match(AUTHORIZATION_SETTINGS_STYLES, /@media\(max-width:520px\)/u, "Draft C responsive 390px scope select collapse");
  assert.match(AUTHORIZATION_SETTINGS_CLIENT, /\/api\/host\/directory-grants/u, "merges local folder grants into Folders group");
});

test("U-LINE Personal Space cross-space UI renders across zh/en/ja and removes legacy Assistant overview_grants matrix", () => {
  for (const [locale, expected] of [
    ["zh", { title: "跨空间使用", toggle: "允许跨空间使用", safe: "发送、删除这类做了就收不回的事" }],
    ["en", { title: "Cross-space use", toggle: "Allow cross-space use", safe: "Anything that can’t be undone" }],
    ["ja", { title: "スペース間の利用", toggle: "スペース間の利用を許可", safe: "送信や削除など取り消せない操作" }],
  ] as const) {
    const html = runWithLocale(locale, () => renderPersonalCrossSpaceSection());
    assert.ok(html.includes("data-personal-cross-space"), locale);
    assert.ok(html.includes("data-cross-space-master"), locale);
    assert.ok(html.includes("data-cross-space-all-projects"), locale);
    assert.ok(html.includes("data-cross-space-empty"), locale);
    assert.ok(html.includes(expected.title), locale);
    assert.ok(html.includes(expected.toggle), locale);
    assert.ok(html.includes(expected.safe), locale);

    const assistantForms = runWithLocale(locale, () => renderAssistantPreferenceForms());
    assert.ok(!assistantForms.includes("data-assistant-overview"), locale + ": legacy 22-field overview_grants matrix removed from Assistant settings");
  }
  assert.match(PERSONAL_CROSS_SPACE_CLIENT_SCRIPT, /\/api\/settings\/personal\/cross-space/u, "wires to #30 backend API");
});
