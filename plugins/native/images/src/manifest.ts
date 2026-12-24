import type { PluginManifest, PluginRouteDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { localizeManifestActions, localizeManifestPermissions } from "@molis-ai/molis-work-plugin-sdk";
import { IMAGES_ACTION_PERMISSIONS, imagePublications, imagesActions, publicationActions } from "./actions.js";
import { IMAGES_PERSON_SETTINGS } from "./connections.js";
import { IMAGES_PLUGIN_ID } from "./contract.js";
import { IMAGES_DATABASE, IMAGES_FILES_WRITE, IMAGES_IMAGE_GENERATION, IMAGES_OWNER_FILES } from "./declarations.js";
import { imagesSync } from "./replication.js";

const ACTION_TEXT = {
  "images.jobs.edit_copy": ["images.cap.jobs-edit-copy.title", "images.cap.jobs-edit-copy.description"],
  "images.recipe.pin": ["images.cap.recipe-pin.title", "images.cap.recipe-pin.description"],
  "images.recipe.preview": ["images.cap.recipe-preview.title", "images.cap.recipe-preview.description"],
  "images.recipe.compare": ["images.cap.recipe-compare.title", "images.cap.recipe-compare.description"],
  "images.recipe.continue": ["images.cap.recipe-continue.title", "images.cap.recipe-continue.description"],
  "images.picture.pin": ["images.cap.picture-pin.title", "images.cap.picture-pin.description"],
  "images.picture.preview": ["images.cap.picture-preview.title", "images.cap.picture-preview.description"],
  "images.picture.compare": ["images.cap.picture-compare.title", "images.cap.picture-compare.description"],
  "images.picture.continue": ["images.cap.picture-continue.title", "images.cap.picture-continue.description"],
  "images.connection.usages": ["images.cap.connection-usages.title", "images.cap.connection-usages.description"],
  "images.connections.list": ["images.cap.connections-list.title", "images.cap.connections-list.description"],
  "images.connections.save": ["images.cap.connections-save.title", "images.cap.connections-save.description"],
  "images.connections.delete": ["images.cap.connections-delete.title", "images.cap.connections-delete.description"],
  "images.jobs.list": ["images.cap.jobs-list.title", "images.cap.jobs-list.description"],
  "images.jobs.get": ["images.cap.jobs-get.title", "images.cap.jobs-get.description"],
  "images.jobs.start": ["images.cap.jobs-start.title", "images.cap.jobs-start.description"],
  "images.jobs.cancel": ["images.cap.jobs-cancel.title", "images.cap.jobs-cancel.description"],
  "images.jobs.delete": ["images.cap.jobs-delete.title", "images.cap.jobs-delete.description"],
  "images.images.read": ["images.cap.images-read.title", "images.cap.images-read.description"],
  "images.images.save_copy": ["images.cap.images-save-copy.title", "images.cap.images-save-copy.description"],
  "images.background.tasks": ["images.cap.background-tasks.title", "images.cap.background-tasks.description"],
  "images.search.entries": ["images.cap.search-entries.title", "images.cap.search-entries.description"],
  "images.subject.read": ["images.cap.subject-read.title", "images.cap.subject-read.description"],
  "images.files.entries": ["images.cap.files-entries.title", "images.cap.files-entries.description"],
  "images.files.content": ["images.cap.files-content.title", "images.cap.files-content.description"],
} as const;

const PERMISSION_REASONS = {
  "artifact:read": { reason: "读取从工作资产包还原进来的图片", key: "images.permission.artifact-read.reason" },
  "artifact:write": { reason: "把生图任务或单张图片保存为固定版本", key: "images.permission.artifact-write.reason" },
  "images:write": { reason: "另存和编辑当前分区里的生图任务或图片", key: "images.permission.images-write.reason" },
  "images:connections:read": { reason: "查看已保存的生图服务配置与当前连接状态（不读取密钥）", key: "images.permission.images-connections-read.reason" },
  "images:connections:write": { reason: "新建、修改或删除生图服务配置", key: "images.permission.images-connections-write.reason" },
  "images:read": { reason: "查看当前项目的生图任务、记录与已生成的图片", key: "images.permission.images-read.reason" },
  "images:generate": { reason: "发起新的图片生成任务或停止这台电脑上的等待", key: "images.permission.images-generate.reason" },
  "model:invoke": { reason: "在你明确发起生成时调用所选的图片生成服务", key: "images.permission.model-invoke.reason" },
  "images:files:write": { reason: "在这台电脑上保存和删除已生成的图片文件", key: "images.permission.images-files-write.reason" },
  "images:delete": { reason: "删除已完成、失败或已取消的生图记录与图片", key: "images.permission.images-delete.reason" },
  "storage:private": { reason: "在这台电脑上保存生图服务配置、项目生成记录与图片文件", key: "images.permission.storage-private.reason" },
  "actions:delegate": { reason: "把选中的图片保存到项目里支持接收文件的其他插件", key: "images.permission.actions-delegate.reason" },
} as const;

export const IMAGES_UI_CONTRIBUTION_ID = "io.molis.work.native.images.ui.v1";
const routes: PluginRouteDeclaration[] = [
  { route_id: "images.connections.list", method: "GET", path: "/connections", permission: "images:connections:read" },
  { route_id: "images.connections.save", method: "POST", path: "/connections", permission: "images:connections:write" },
  { route_id: "images.connections.delete", method: "DELETE", path: "/connections/:id", permission: "images:connections:write" },
  { route_id: "images.jobs.list", method: "GET", path: "/jobs", permission: "images:read" },
  { route_id: "images.jobs.get", method: "GET", path: "/jobs/:id", permission: "images:read" },
  { route_id: "images.jobs.start", method: "POST", path: "/jobs", permission: "images:generate" },
  { route_id: "images.jobs.edit_copy", method: "POST", path: "/jobs/:id/edit", permission: "images:write" },
  { route_id: "images.jobs.cancel", method: "POST", path: "/jobs/:id/cancel", permission: "images:generate" },
  { route_id: "images.jobs.delete", method: "DELETE", path: "/jobs/:id", permission: "images:delete" },
  { route_id: "images.images.read", method: "GET", path: "/jobs/:id/images/:image_id", permission: "images:read" },
  { route_id: "images.images.shelf", method: "POST", path: "/jobs/:id/images/:image_id/shelf", permission: "images:read" },
];

export const imagesManifest: PluginManifest = {
  plugin_uuid: IMAGES_PLUGIN_ID,
  name: "图片",
  sync: imagesSync,
  name_text: { key: "images.directory.name" },
  summary: "Generate images from descriptions using an authorized service, check jobs and read saved results. Only the person can view or manage service settings.",
  summary_text: { key: "images.directory.summary" },
  market: { category: "media" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  actions: localizeManifestActions([...Object.values(imagesActions), ...publicationActions], ACTION_TEXT),
  // Each partition's own jobs and pictures (specs/unified-partition-plugins §4.2, batch 108); the image services are the person's.
  databases: { partition: IMAGES_DATABASE },
  // Its generations in the Home's list of background work, read from its own library without starting it (V17, batch 108).
  overview_projection: { kinds: ["background_task"], refresh: { revalidate_on_visible: true } },
  notifications: { channels: [{ channel_id: "unfinished", name: "没生成完", name_text: { key: "images.notification.unfinished" },
    description: "生成到一半停了，图片没有出来", description_text: { key: "images.notification.unfinished-about" }, recommended: "gentle" }] },
  mainline: { refresh: { revalidate_on_visible: true } },
  person_settings: { keys: IMAGES_PERSON_SETTINGS },
  owner_files: IMAGES_OWNER_FILES,
  image_generation: IMAGES_IMAGE_GENERATION,
  routes: routes.map(route => route.method === "POST" ? { ...route, max_body_bytes: 160_000 } : route),
  permissions: localizeManifestPermissions([
    // Without it a job cannot save its images, so it is not one the person can leave out.
    ...IMAGES_ACTION_PERMISSIONS.map(permission => permission === IMAGES_FILES_WRITE
      ? { permission, reason: "保存和删除本机生成的图片文件" } : { permission, reason: "图片动作" }),
    { permission: "storage:private", reason: "保存生图配置、项目生成记录和本机图片" },
    // A picture restored from a work-assets bundle is kept by the 成果库; Images previews and compares it by reading it there.
    { permission: "artifact:read", reason: "读取从工作资产包还原进来的图片" },
    { permission: "actions:delegate", reason: "将选中的图片保存到项目里支持接收文件的其他插件" },
  ], PERMISSION_REASONS),
  capabilities: { provides: [] },
  artifacts: { produces: imagePublications.produces, consumes: [] },
  push: { kinds: imagePublications.kinds },
  ui: {
    locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "images" },
    help: {
      default_topic: "page",
      topics: [{
        id: "page",
        title: { key: "images.help.title" },
        sections: [
          { id: "what", heading: { key: "common.help.section-what" }, body: { key: "images.help.what" } },
          { id: "examples", heading: { key: "common.help.section-examples" }, items: [{ key: "images.help.example-1" }, { key: "images.help.example-2" }] },
          { id: "scope", heading: { key: "common.help.section-scope" }, body: { key: "images.help.scope" } },
          { id: "advanced", heading: { key: "common.help.section-advanced" }, collapsible: true, summary: { key: "images.help.advanced-summary" }, body: { key: "images.help.advanced" } },
        ],
      }],
    },
    contributions: [IMAGES_UI_CONTRIBUTION_ID],
    search_row: { selector: "[data-images-job]", id_dataset: "imagesJob" },
    views: [{
      view_id: "directory", slot: "navigator", title: "图片", title_text: { key: "images.directory.view-directory" },
      contribution_id: IMAGES_UI_CONTRIBUTION_ID, icon: "image", order: 60, group: "make", accepts_objects: true,
      refresh: { revalidate_on_visible: true },
    }],
  },
};
