import type { PromptDeclaration } from "@molis-ai/molis-work-contracts/platform/model-prompts";
import { HOST_ASSISTANT_WORK_CHANGED_EVENT, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { CONVERSATION_HOST_TOOLS, type AgentManifest, type PluginMethodDefinition } from "@molis-ai/molis-work-contracts/platform/plugin-agent";
import { localizeManifestActions, skillBodyPath } from "@molis-ai/molis-work-plugin-sdk";
import { TODO_ACTIONS, TODO_ACTION_PERMISSIONS, todoPublication } from "./actions.js";
import { TODO_PLUGIN_ID } from "./contract.js";
import { methodBody } from "./native-markdown.js";
import { todoPresentation } from "./presentation.js";
import { todoSync } from "./replication.js";
import { NUDGE_CHANNEL_ID } from "./reminders.js";
import { TODO_DATABASE } from "./store-support.js";
import { TODO_UI_CONTRIBUTION_ID } from "./ui.js";

export { TODO_PLUGIN_ID };
export const TODO_ORGANIZER_ROLE = "organizer";

const FIND_WORK = [{ source: { kind: "plugin" as const, plugin_id: TODO_PLUGIN_ID }, skill_id: "todo-find-work" }];

/** Everything Todo tells a model, as its Manifest declares it. Each body is `prompts/<prompt_id>.md`. */
export const todoPrompts: readonly PromptDeclaration[] = [
  { prompt_id: "todo.organize.basic", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "todo.agent-prompt.todo-organize-basic.title" }, purpose: { key: "todo.agent-prompt.todo-organize-basic.purpose" },
    used_by: [{ key: "todo.agent-prompt.todo-organize-basic.used-by-1" }, { key: "todo.agent-prompt.todo-organize-basic.used-by-2" }, { key: "todo.agent-prompt.todo-organize-organizer.used-by-1" }],
    skills: FIND_WORK },
  { prompt_id: "todo.organize.organizer", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "todo.agent-prompt.todo-organize-organizer.title" }, purpose: { key: "todo.agent-prompt.todo-organize-organizer.purpose" },
    used_by: [{ key: "todo.agent-prompt.todo-organize-organizer.used-by-1" }], skills: FIND_WORK },
  { prompt_id: "todo.dates.read", kind: "instruction", class: "editable", reply_language: "follow",
    title: { key: "todo.agent-prompt.todo-dates-read.title" }, purpose: { key: "todo.agent-prompt.todo-dates-read.purpose" },
    used_by: [{ key: "todo.agent-prompt.todo-dates-read.used-by-1" }] },
  { prompt_id: "todo.nudge.draft", kind: "instruction", class: "editable", reply_language: "none",
    title: { key: "todo.agent-prompt.todo-nudge-draft.title" }, purpose: { key: "todo.agent-prompt.todo-nudge-draft.purpose" },
    used_by: [{ key: "todo.agent-prompt.todo-nudge-draft.used-by-1" }] },
  { prompt_id: "todo-organizer", kind: "agent", class: "editable", reply_language: "follow",
    title: { key: "todo.agent-prompt.todo-organizer.title" }, purpose: { key: "todo.agent-prompt.todo-organizer.purpose" },
    used_by: [{ key: "todo.agent-prompt.todo-organize-organizer.used-by-1" }] },
];

/** 待办整理师: an optional specialist with no folder tools, only unified actions; every write goes through review. */
export const todoAgentManifest: AgentManifest = {
  roles: [{ role_id: TODO_ORGANIZER_ROLE, name: "待办整理师", execution: "operate", prompts: ["todo-organizer"], host_tools: [...CONVERSATION_HOST_TOOLS],
    skills: ["todo-organize", "todo-advance", "todo-find-work"].map(skill_id => ({ source: { kind: "plugin" as const, plugin_id: TODO_PLUGIN_ID }, skill_id })) }],
};

export const todoSkills: readonly PluginMethodDefinition[] = [
  { skill_id: "todo-organize", name: "Organize to-dos",
    summary: "Turns mail, files, meeting notes, web pages, or current content into candidate to-dos, finds missed ones, and explains which plans a message changes. Nothing is added before confirmation.",
    tools: ["find-capabilities", "read-capability", "change-capability", "ask-user"],
    description: "Use when extracting to-dos from emails, files, meeting notes, web pages, or current content, checking for missed items, or reviewing how a message affects existing plans. Candidates are staged for confirmation first.",
    when_to_use: "When you have materials to turn into to-dos, want to check recent materials for missed items, or need to see how an email affects existing plans.",
    when_not_to_use: "Not for advancing an existing to-do (use Advance a to-do), or for simply adding, listing, or editing a single to-do.",
    applies_to: "assistant", body: methodBody("todo-organize") },
  { skill_id: "todo-advance", name: "Advance a to-do",
    summary: "Moves one to-do forward: clarifies the next step and blockers, drafts helpful messages or briefs, and proposes status changes for confirmation.",
    tools: ["find-capabilities", "read-capability", "change-capability", "ask-user"],
    description: "Use when moving a specific to-do forward. Clarifies the next step and blockers, drafts helpful messages or briefs, and proposes status changes for your confirmation before applying them.",
    when_to_use: "When you have a specific to-do and want help drafting messages, preparing questions, writing a brief, or scheduling dates and reminders.",
    when_not_to_use: "Not for extracting new to-dos from materials (use Organize to-dos), or for simply listing to-dos or updating status.",
    applies_to: "assistant", body: methodBody("todo-advance") },
  { skill_id: "todo-find-work", name: "Find to-dos in materials",
    summary: "Distinguishes requests for the person, their own commitments, items waiting on others, and background-only info, and reads the dates mentioned.",
    tools: [],
    description: "Distinguishes requests for you, your own commitments, items waiting on others, and background-only info across emails, notes, files, or messages, and reads the dates mentioned.",
    when_to_use: "When reading materials to find to-dos, commitments, waiting items, or due dates, including checking for missed ones.",
    when_not_to_use: "Not for advancing an existing to-do (use Advance a to-do), or simply viewing or editing to-dos.",
    applies_to: "assistant", body: methodBody("todo-find-work") },
];

const ACTION_TEXT = {
  "todo.item.pin": ["todo.item.artifact.pin.title", "todo.item.artifact.pin.description"],
  "todo.item.preview": ["todo.item.artifact.preview.title", "todo.item.artifact.preview.description"],
  "todo.item.compare": ["todo.item.artifact.compare.title", "todo.item.artifact.compare.description"],
  "todo.item.continue": ["todo.item.artifact.continue.title", "todo.item.artifact.continue.description"],
  "todo.items.list": ["todo.actions.items-list.title", "todo.actions.items-list.description"],
  "todo.items.get": ["todo.actions.items-get.title", "todo.actions.items-get.description"],
  "todo.items.create": ["todo.actions.items-create.title", "todo.actions.items-create.description"],
  "todo.items.update": ["todo.actions.items-update.title", "todo.actions.items-update.description"],
  "todo.items.status": ["todo.actions.items-status.title", "todo.actions.items-status.description"],
  "todo.items.archive": ["todo.actions.items-archive.title", "todo.actions.items-archive.description"],
  "todo.items.delete": ["todo.actions.items-delete.title", "todo.actions.items-delete.description"],
  "todo.items.restore": ["todo.actions.items-restore.title", "todo.actions.items-restore.description"],
  "todo.items.batch": ["todo.actions.items-batch.title", "todo.actions.items-batch.description"],
  "todo.changes.revert": ["todo.actions.changes-revert.title", "todo.actions.changes-revert.description"],
  "todo.items.link": ["todo.actions.items-link.title", "todo.actions.items-link.description"],
  "todo.reminders.due": ["todo.actions.reminders-due.title", "todo.actions.reminders-due.description"],
  "todo.reminders.acknowledge": ["todo.actions.reminders-acknowledge.title", "todo.actions.reminders-acknowledge.description"],
  "todo.placement.export": ["todo.actions.placement-export.title", "todo.actions.placement-export.description"],
  "todo.placement.put": ["todo.actions.placement-put.title", "todo.actions.placement-put.description"],
  "todo.placement.remove": ["todo.actions.placement-remove.title", "todo.actions.placement-remove.description"],
  "todo.events": ["todo.actions.events.title", "todo.actions.events.description"],
  "todo.search.entries": ["todo.actions.search-entries.title", "todo.actions.search-entries.description"],
  "todo.item.subject.read": ["todo.actions.item-subject-read.title", "todo.actions.item-subject-read.description"],
  "todo.composer.pick": ["todo.actions.composer-pick.title", "todo.actions.composer-pick.description"],
  "todo.fragment.offers": ["todo.actions.fragment-offers.title", "todo.actions.fragment-offers.description"],
  "todo.organize.extract": ["todo.actions.organize-extract.title", "todo.actions.organize-extract.description"],
  "todo.organize.list": ["todo.actions.organize-list.title", "todo.actions.organize-list.description"],
  "todo.organize.get": ["todo.actions.organize-get.title", "todo.actions.organize-get.description"],
  "todo.organize.apply": ["todo.actions.organize-apply.title", "todo.actions.organize-apply.description"],
  "todo.organize.close": ["todo.actions.organize-close.title", "todo.actions.organize-close.description"],
  "todo.organize.reopen": ["todo.actions.organize-reopen.title", "todo.actions.organize-reopen.description"],
  "todo.batch.subject.read": ["todo.actions.batch-subject-read.title", "todo.actions.batch-subject-read.description"],
  "todo.onboarding.draft": ["todo.actions.onboarding-draft.title", "todo.actions.onboarding-draft.description"],
  "todo.onboarding.get": ["todo.actions.onboarding-get.title", "todo.actions.onboarding-get.description"],
  "todo.onboarding.keep": ["todo.actions.onboarding-keep.title", "todo.actions.onboarding-keep.description"],
  "todo.dates.read": ["todo.actions.dates-read.title", "todo.actions.dates-read.description"],
  "todo.nudge.draft": ["todo.actions.nudge-draft.title", "todo.actions.nudge-draft.description"],
  "todo.nudge.record": ["todo.actions.nudge-record.title", "todo.actions.nudge-record.description"],
  "todo.work-item.create": ["todo.actions.work-item-create.title", "todo.actions.work-item-create.description"],
  "todo.work-item.complete": ["todo.actions.work-item-complete.title", "todo.actions.work-item-complete.description"],
  "todo.presentation.values": ["todo.actions.presentation-values.title", "todo.actions.presentation-values.description"],
  "todo.presentation.overview": ["todo.actions.presentation-overview.title", "todo.actions.presentation-overview.description"],
} as const;

const TODO_BODY_BYTES = 1_000_000;

export const todoManifest: PluginManifest = {
  prompts: todoPrompts,
  plugin_uuid: TODO_PLUGIN_ID,
  name: "待办",
  name_text: { key: "todo.directory.name" },
  summary: "Track to-dos, dates, reminders and who the person is waiting on. Organize source materials into a draft for review.", summary_text: { key: "todo.directory.summary" },
  market: { category: "plan" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [
    { permission: "storage:private", reason: "在本机保存待办事项和修改记录", reason_text: { key: "todo.permission.storage-private.reason" } },
    { permission: "skills:read", reason: "供待办整理师按需读取内置的整理方法", reason_text: { key: "todo.permission.skills-read.reason" } },
    ...TODO_ACTION_PERMISSIONS.map(permission => permission === "artifact:write"
      ? { permission, reason: "将所选待办保存为只读固定版本以便发布", reason_text: { key: "todo.permission.artifact-write.reason" } }
      : permission === "model:invoke"
        ? { permission, reason: "将相关待办和材料交给所选模型，识别日期、整理待办或起草跟进消息", reason_text: { key: "todo.permission.model-invoke.reason" } }
        : { permission, reason: "在你的权限范围内读取、新建或整理待办", reason_text: { key: "todo.permission.action.reason" } }),
  ],
  capabilities: { provides: [] },
  events: { publishes: [], subscribes: [{ event_type_id: HOST_ASSISTANT_WORK_CHANGED_EVENT, type_version: 1 }] },
  artifacts: { produces: [todoPublication.produces], consumes: [] },
  push: { kinds: [todoPublication.push] },
  actions: localizeManifestActions(TODO_ACTIONS, ACTION_TEXT), sync: todoSync,
  presentation: todoPresentation,
  read_groups: [{ group_id: "todo", title: "待办", title_text: { key: "todo.read-group.todo.title" },
    description: "待办事项、相关日期与到期提醒", description_text: { key: "todo.read-group.todo.description" },
    actions: ["todo.items.list", "todo.items.get", "todo.item.subject.read", "todo.search.entries", "todo.reminders.due", "todo.events"] }],
  databases: { partition: TODO_DATABASE },
  overview_projection: { kinds: ["task"], refresh: { revalidate_on_visible: true } },
  mainline: { refresh: { interval_ms: 60_000, revalidate_on_visible: true } },
  notifications: { channels: [
    { channel_id: NUDGE_CHANNEL_ID, name: "待跟进提醒", name_text: { key: "todo.notification.nudge" }, description: "到达跟进日期时，待办仍处于「等待他人」状态", description_text: { key: "todo.notification.nudge-about" }, recommended: "gentle" },
  ] },
  routes: [
    { route_id: "todo.list", method: "GET", path: "/items" },
    { route_id: "todo.create", method: "POST", path: "/items", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.batch", method: "POST", path: "/batch", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.revert", method: "POST", path: "/revert", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.reminders", method: "GET", path: "/reminders" },
    { route_id: "todo.dates.read", method: "POST", path: "/dates/read", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.nudge.draft", method: "POST", path: "/nudge/draft", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.nudge.record", method: "POST", path: "/nudge", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.organize.list", method: "GET", path: "/organize" },
    { route_id: "todo.organize.get", method: "GET", path: "/organize/:id" },
    { route_id: "todo.organize.apply", method: "POST", path: "/organize/:id/apply", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.organize.close", method: "POST", path: "/organize/:id/close", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.get", method: "GET", path: "/items/:id" },
    { route_id: "todo.update", method: "POST", path: "/items/:id", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.status", method: "POST", path: "/items/:id/status", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.archive", method: "POST", path: "/items/:id/archive", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.delete", method: "POST", path: "/items/:id/delete", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.link", method: "POST", path: "/items/:id/link", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.acknowledge", method: "POST", path: "/items/:id/acknowledge", max_body_bytes: TODO_BODY_BYTES },
  ],
  agent: todoAgentManifest,
  methods: todoSkills.map(({ body: _body, ...declared }) => ({ ...declared, tools: [...declared.tools], body: skillBodyPath(declared.skill_id) })),
  ui: { style_features: ["recurrence-editor"], locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "todo" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "todo.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "todo.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "todo.help.example-1" }, { key: "todo.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "todo.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "todo.help.advanced-summary" }, body: { key: "todo.help.advanced" } },
        ],
      }],
    },
    contributions: [TODO_UI_CONTRIBUTION_ID],
    search_row: { selector: "[data-todo-id]", id_dataset: "todoId" },
    views: [
      { view_id: "todo", slot: "navigator", refresh: { revalidate_on_visible: true, triggers: [HOST_ASSISTANT_WORK_CHANGED_EVENT] }, title: "待办", title_text: { key: "todo.directory.view-todo" }, contribution_id: TODO_UI_CONTRIBUTION_ID, icon: "list", order: 25, group: "personal", accepts_objects: true },
    ],
  },
};
