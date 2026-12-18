import { todoPublication } from "./publication.js";
import { todoPrompts } from "./prompts.js";
import { todoSync } from "./replication.js";
import { HOST_ASSISTANT_WORK_CHANGED_EVENT, type PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { TODO_PLUGIN_ID } from "./contract.js";
import { TODO_ACTIONS, TODO_ACTION_PERMISSIONS } from "./actions.js";
import { localizeManifestActions, skillBodyPath } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT } from "./manifest-action-text.js";
import { TODO_UI_CONTRIBUTION_ID } from "./ui.js";
import { todoAgentManifest, todoSkills } from "./roles.js";
import { TODO_DATABASE } from "./database.js";

export { TODO_PLUGIN_ID };

/** The most one request may carry, as on the Host's native path before W5-01. */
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
    { permission: "skills:read", reason: "待办整理师按需读取它装配的整理方法", reason_text: { key: "todo.permission.skills-read.reason" } },
    ...TODO_ACTION_PERMISSIONS.map(permission => permission === "artifact:write"
      ? { permission, reason: "将所选内容固定为可发布的版本", reason_text: { key: "todo.permission.artifact-write.reason" } }
      : { permission, reason: "按你的权限读取、新建或整理待办", reason_text: { key: "todo.permission.action.reason" } }),
  ],
  capabilities: { provides: [] },
  // The open todo lists the Assistant's works related to it: they change outside Todo, and the Host says so for Todo's own objects.
  events: { publishes: [], subscribes: [{ event_type_id: HOST_ASSISTANT_WORK_CHANGED_EVENT, type_version: 1 }] },
  artifacts: { produces: [todoPublication.produces], consumes: [] },
  push: { kinds: [todoPublication.push] },
  actions: localizeManifestActions(TODO_ACTIONS, ACTION_TEXT), sync:todoSync,
  // What another plugin's background task may be let read, one switch per group (specs/proactive-assistant/schedule-task-reads.md §3.2).
  read_groups: [{ group_id: "todo", title: "待办", title_text: { key: "todo.read-group.todo.title" },
    description: "待办事项、它们的日期与到期提醒", description_text: { key: "todo.read-group.todo.description" },
    actions: ["todo.items.list", "todo.items.get", "todo.item.subject.read", "todo.search.entries", "todo.reminders.due", "todo.events"] }],
  // Each partition's own library (specs/unified-partition-plugins §4.2); its open todos are the overview's tasks, their reminders ring from there.
  databases: { partition: TODO_DATABASE },
  overview_projection: { kinds: ["task"], refresh: { revalidate_on_visible: true } },
  mainline: { refresh: { interval_ms: 60_000, revalidate_on_visible: true } },
  // Fixed paths before `/items/:id`, and each mapped to the action of the same name in ./plugin.ts.
  routes: [
    { route_id: "todo.list", method: "GET", path: "/items" },
    { route_id: "todo.create", method: "POST", path: "/items", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.batch", method: "POST", path: "/batch", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.revert", method: "POST", path: "/revert", max_body_bytes: TODO_BODY_BYTES },
    { route_id: "todo.reminders", method: "GET", path: "/reminders" },
    { route_id: "todo.dates.read", method: "POST", path: "/dates/read", max_body_bytes: TODO_BODY_BYTES },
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
  // Offered to other Agents for business work; bodies in ./roles.ts.
  methods: todoSkills.map(({ body: _body, ...declared }) => ({ ...declared, tools: [...declared.tools], body: skillBodyPath(declared.skill_id) })),
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "todo" },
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
      { view_id: "todo", slot: "navigator", refresh: { revalidate_on_visible: true, triggers: [HOST_ASSISTANT_WORK_CHANGED_EVENT] }, title: "待办", title_text: { key: "todo.directory.view-todo" }, contribution_id: TODO_UI_CONTRIBUTION_ID, icon: "list", hue: "green", order: 25, group: "personal", accepts_objects: true },
    ],
  },
};
