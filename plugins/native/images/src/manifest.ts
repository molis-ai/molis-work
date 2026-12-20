import { imagesActions, IMAGES_ACTION_PERMISSIONS } from "./actions.js";
import { localizeManifestActions, localizeManifestPermissions } from "@molis-ai/molis-work-plugin-sdk";
import { ACTION_TEXT, PERMISSION_REASONS } from "./action-text.js";
import { imagePublications, publicationActions } from "./publication.js";
import { IMAGES_FILES_WRITE, IMAGES_OWNER_FILES } from "./owner-files.js";
import type { PluginManifest, PluginRouteDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin";
import { IMAGES_PLUGIN_ID } from "./contract.js";
import { IMAGES_DATABASE } from "./database.js";
import { IMAGES_IMAGE_GENERATION } from "./image-generation.js";
import { imagesSync } from './replication.js';
import { IMAGES_PERSON_SETTINGS } from "./connections.js";

export const IMAGES_UI_CONTRIBUTION_ID = "io.molis.work.native.images.ui.v1";
const routes: PluginRouteDeclaration[] = [
  {route_id:"images.connections.list",method:"GET",path:"/connections",permission:"images:connections:read"},
  {route_id:"images.connections.save",method:"POST",path:"/connections",permission:"images:connections:write"},
  {route_id:"images.connections.delete",method:"DELETE",path:"/connections/:id",permission:"images:connections:write"},
  {route_id:"images.jobs.list",method:"GET",path:"/jobs",permission:"images:read"},
  {route_id:"images.jobs.get",method:"GET",path:"/jobs/:id",permission:"images:read"},
  {route_id:"images.jobs.start",method:"POST",path:"/jobs",permission:"images:generate"},
  {route_id:"images.jobs.edit_copy",method:"POST",path:"/jobs/:id/edit",permission:"images:write"},
  {route_id:"images.jobs.cancel",method:"POST",path:"/jobs/:id/cancel",permission:"images:generate"},
  {route_id:"images.jobs.delete",method:"DELETE",path:"/jobs/:id",permission:"images:delete"},
  {route_id:"images.images.read",method:"GET",path:"/jobs/:id/images/:image_id",permission:"images:read"},
  {route_id:"images.images.shelf",method:"POST",path:"/jobs/:id/images/:image_id/shelf",permission:"images:read"},
];
export const imagesManifest: PluginManifest = {
  plugin_uuid: IMAGES_PLUGIN_ID,
  name: "图片",
  sync: imagesSync,
  name_text: { key: "images.directory.name" },
  summary: "Generate images from descriptions using an authorized service, check jobs and read saved results. Only the person can view or manage service settings.", summary_text: { key: "images.directory.summary" },
  market: { category: "media" },
  publisher: { publisher_id: "molis" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  actions: localizeManifestActions([...Object.values(imagesActions), ...publicationActions], ACTION_TEXT),
  // Each partition's own jobs and pictures (specs/unified-partition-plugins §4.2, batch 108); the image services are the person's.
  databases: { partition: IMAGES_DATABASE },
  // Its generations in the Home's list of background work, read from its own library without starting it (V17, batch 108).
  overview_projection: { kinds: ["background_task"], refresh: { revalidate_on_visible: true } },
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
  ui: { locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "images" },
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
    views: [{ view_id: "directory", slot: "navigator", title: "图片", title_text: { key: "images.directory.view-directory" }, contribution_id: IMAGES_UI_CONTRIBUTION_ID, icon: "image", hue: "pink", order: 60, group: "make", accepts_objects: true,
      refresh: { revalidate_on_visible: true } }],
  },
};
