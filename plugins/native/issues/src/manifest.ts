import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { localizeManifestActions, skillBodyPath } from "@molis-ai/molis-work-plugin-sdk";
import { ISSUES_ACTIONS } from "./actions.js";
import { methodBody } from "./native-markdown.js";
import { ISSUE_BODY_BYTES, ISSUES_DATABASE, ISSUES_PLUGIN_ID, issuesSync } from "./store.js";

const ACTION_TEXT = {
  "issues.prepare": ["issues.actions.prepare.title", "issues.actions.prepare.description"],
  "issues.cancel_capture": ["issues.actions.cancel-capture.title", "issues.actions.cancel-capture.description"],
  "issues.name_draft": ["issues.actions.name-draft.title", "issues.actions.name-draft.description"],
  "issues.suggest_name": ["issues.actions.suggest-name.title", "issues.actions.suggest-name.description"],
  "issues.capture": ["issues.actions.capture.title", "issues.actions.capture.description"],
  "issues.discard": ["issues.actions.discard.title", "issues.actions.discard.description"],
  "issues.list": ["issues.actions.list.title", "issues.actions.list.description"],
  "issues.search.entries": ["issues.actions.search-entries.title", "issues.actions.search-entries.description"],
  "issues.subject.read": ["issues.actions.subject-read.title", "issues.actions.subject-read.description"],
  "issues.read": ["issues.actions.read.title", "issues.actions.read.description"],
  "issues.create": ["issues.actions.create.title", "issues.actions.create.description"],
  "issues.update": ["issues.actions.update.title", "issues.actions.update.description"],
  "issues.delete": ["issues.actions.delete.title", "issues.actions.delete.description"],
  "issues.restore": ["issues.actions.restore.title", "issues.actions.restore.description"],
} as const;

/** Everything Issues tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const issuesPrompts: readonly PromptDeclaration[] = [
  // Names one capture or one edit of a saved record: a title and a type, or the one question to ask instead (ISSUE-50, ISSUE-51). Both are
  // generated words, so they follow the person's interface language. The rules are the `issues-naming` method's; the body says only what
  // this one call's data means.
  { prompt_id: "issues.name", kind: "instruction", class: "editable", reply_language: "follow", person_words: false,
    skills: [{ source: { kind: "plugin", plugin_id: ISSUES_PLUGIN_ID }, skill_id: "issues-naming" }],
    title: { key: "issues.agent-prompt.issues-name.title" }, purpose: { key: "issues.agent-prompt.issues-name.purpose" },
    used_by: [{ key: "issues.agent-prompt.issues-name.used-by-1" }, { key: "issues.agent-prompt.issues-name.used-by-2" }],
    memory_cards: [{ provider_id: "system.assistant", category_id: "conversation", card_id: "naming", reason: "Follows your naming preferences when titling issues", reason_text: { key: "issues.agent-prompt.issues-name.naming-reason" } }] },
];

/**
 * How the Assistant records and manages a person's Issues in a conversation, and how any Issue is named (ISSUE-52, ISSUE-53).
 * Only Issue's own rules are here; the page names its captures itself, following `issues-naming`, and never asks the
 * Assistant. The recording method states only a minimum of one sentence each for evidence, title and type (built-in methods
 * start off and are opened one by one) and points to that method for the complete rules. Which tool reaches an action, and
 * what happens when one is refused, is the gateway's to say.
 */
export const issuesSkills: readonly PluginMethodDefinition[] = [{
  skill_id: "issues-capture", name: "Record and manage personal issues",
  summary: "Use when the user asks to record, view, edit, or delete a personal issue. Record only issues the user raises without diagnosing causes or proposing fixes.",
  // `applies_to` is "assistant": it records through the business tools, which Coding's roles do not have.
  // Method tools are a declaration (contracts SKILL_TOOLS); the Assistant's gateway also offers change-reversible.
  tools: ["suggest-action", "ask-user", "find-capabilities", "read-capability", "change-capability"],
  description: "Use when the user asks to record, view, edit, or delete a personal issue. Record only issues the user raises without diagnosing causes or proposing fixes.",
  when_to_use: "The user explicitly wants to save an issue or view, edit, or delete a recorded personal issue.",
  when_not_to_use: "Don’t use for diagnosis, repairs, solution writing, an unrequested record, or shared team tickets.",
  applies_to: "assistant",
  body: methodBody("issues-capture"),
}, {
  skill_id: "issues-naming", name: "Name and classify a personal issue",
  summary: "Writes a title and picks a type for a recorded problem from the person's own words and screenshots, or asks one question when there is not enough to go on.",
  tools: [],
  description: "Use it to give a recorded problem a title and a type: what counts as enough to record, how the title reads and which type applies. The recording method follows these rules.",
  when_to_use: "A problem is being recorded, or one in the person's own words or screenshots needs a title or a type.",
  when_not_to_use: "Viewing, editing or deleting saved issues without renaming them.",
  applies_to: "assistant",
  body: methodBody("issues-naming"),
}];

export const ISSUES_UI_CONTRIBUTION_ID = "io.molis.work.native.issues.ui.v1";
export const issuesManifest: PluginManifest = {
  prompts: issuesPrompts,
  plugin_uuid: ISSUES_PLUGIN_ID, name: "Issue", name_text: { key: "issues.directory.name" }, summary: "Record, review, and organize the person’s own issues.", summary_text: { key: "issues.directory.summary" },
  market: { category: "plan" },
  publisher: { publisher_id: "molis" }, entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "issues:read", reason: "查看你的个人问题记录", reason_text: { key: "issues.permission.issues-read.reason" } },
    { permission: "issues:write", reason: "记录、编辑和删除你的个人问题", reason_text: { key: "issues.permission.issues-write.reason" } },
    { permission: "storage:private", reason: "在本机的当前空间保存你的问题记录", reason_text: { key: "issues.permission.storage-private.reason" } },
    { permission: "model:invoke", reason: "在你记录或重新整理问题时，调用模型生成标题并判断类型", reason_text: { key: "issues.permission.model-invoke.reason" } },
  ],
  capabilities: { provides: [] }, artifacts: { produces: [], consumes: [] }, actions: localizeManifestActions(ISSUES_ACTIONS, ACTION_TEXT),
  methods: issuesSkills.map(({ body: _body, ...method }) => ({ ...method, tools: [...method.tools], body: skillBodyPath(method.skill_id) })),
  // Each partition's own library (specs/unified-partition-plugins §4.2, batch 108): the personal space's, or a project's where it is enabled.
  databases: { partition: ISSUES_DATABASE },
  sync: issuesSync,
  routes: [
    { route_id: "issues.prepare", method: "POST", path: "/prepare", permission: "issues:write", max_body_bytes: ISSUE_BODY_BYTES },
    { route_id: "issues.cancel_capture", method: "POST", path: "/cancel-capture", permission: "issues:write" },
    { route_id: "issues.name_draft", method: "POST", path: "/name-draft", permission: "issues:write", max_body_bytes: ISSUE_BODY_BYTES },
    { route_id: "issues.suggest_name", method: "POST", path: "/suggest-name", permission: "issues:read", max_body_bytes: ISSUE_BODY_BYTES },
    { route_id: "issues.capture", method: "POST", path: "/capture", permission: "issues:write", max_body_bytes: ISSUE_BODY_BYTES },
    { route_id: "issues.discard", method: "POST", path: "/discard", permission: "issues:write" },
    { route_id: "issues.list", method: "GET", path: "/list", permission: "issues:read" },
    { route_id: "issues.read", method: "GET", path: "/read", permission: "issues:read" },
    { route_id: "issues.create", method: "POST", path: "/create", permission: "issues:write", max_body_bytes: ISSUE_BODY_BYTES },
    { route_id: "issues.update", method: "POST", path: "/update", permission: "issues:write", max_body_bytes: ISSUE_BODY_BYTES },
    { route_id: "issues.delete", method: "POST", path: "/delete", permission: "issues:write" },
  ],
  ui: {
    locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "issues" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "issues.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "issues.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "issues.help.example-1" }, { key: "issues.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "issues.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "issues.help.advanced-summary" }, body: { key: "issues.help.advanced" } },
        ],
      }],
    },
    // A saved record's row: a search hit lands on it, and ⌘/Ctrl- or middle-click opens it as its own tab. A capture still on its way
    // has a row too, but it is not a record yet and opens only in the page that holds it.
    search_row: { selector: "[data-issue-id][data-issue-saved]", id_dataset: "issueId" }, contributions: [ISSUES_UI_CONTRIBUTION_ID], views: [
      { view_id: "directory", slot: "navigator", title: "Issue", title_text: { key: "issues.directory.name" }, contribution_id: ISSUES_UI_CONTRIBUTION_ID, icon: "circle-alert", order: 56 },
      // One record opens in a tab of its own (`molis-work:select-item`, answered by the page's detail; PTG-06, UXP-17).
      { view_id: "issues", slot: "stage", title: "Issue", title_text: { key: "issues.directory.name" }, contribution_id: ISSUES_UI_CONTRIBUTION_ID, accepts_objects: true, refresh: { revalidate_on_visible: true } },
      { view_id: "capture", slot: "side", title: "Issue", title_text: { key: "issues.directory.name" }, contribution_id: ISSUES_UI_CONTRIBUTION_ID, icon: "circle-alert", keys: "Mod+Shift+I", refresh: { revalidate_on_visible: true } },
    ],
  },
};
