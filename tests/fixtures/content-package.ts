import { createHash } from "node:crypto";
import { CONTENT_PACKAGE_FILES, type PluginManifest, type PluginPackageBundle, type PluginPackagePayload } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { PluginMethodDeclaration, SkillResourceRole } from "@molis-ai/molis-work-contracts/platform/plugin-agent";

import type { packageAuthor } from "./code-package.js";

// A signed content package: the package of a plugin with only declarations (Manifest `kind: "content"`, specs/skill-packs/contract-design.md
// §3), with each Skill's body at `skills/<skill_id>/SKILL.md` and its resources beside it. Shared by the install (08-6) and import (08-8) tests.

export const CONTENT_PLUGIN_ID = "39118601-276f-43fe-84ee-2dbb379fd92b";

export interface ContentSkill {
  id: string;
  body?: string;
  version?: number;
  name?: string;
  applies_to?: PluginMethodDeclaration["applies_to"];
  /** Resource path (relative to the Skill's folder, e.g. `references/template.md`) to its text. */
  resources?: Record<string, string>;
  /** The kinds of service the Skill needs (`project-tracker`), named in its body as `~~project tracker`. */
  connector_categories?: string[];
}

export interface ContentPackageOptions {
  pluginId?: string;
  /** Only a label that makes the content differ from another package under the same UUID: a plugin has no version. */
  version?: string;
  skills?: ContentSkill[];
  /** Kept so callers still type-check; it declares nothing any more. */
  compatibleFrom?: string[];
  scope?: "home" | "project";
  requires?: PluginManifest["requires"];
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const roleOf = (path: string): SkillResourceRole => path.startsWith("scripts/") ? "script" : path.startsWith("assets/") ? "asset" : "reference";

/** The default Skill: a meeting-notes body with one reference. */
export const MEETING_NOTES: ContentSkill = { id: "meeting-notes", body: "# 会议纪要\n\n先读 references/template.md，再按它整理。\n", resources: { "references/template.md": "## 模板\n- 结论\n- 待办\n" } };

/** The Manifest and the files of a content package that is in the format. */
export function contentPackageParts(publisher: string, options: ContentPackageOptions = {}): { manifest: PluginManifest; files: Record<string, string> } {
  const files: Record<string, string> = {};
  const methods = (options.skills ?? [MEETING_NOTES]).map((skill): PluginMethodDeclaration => {
    const folder = `${CONTENT_PACKAGE_FILES.skills}/${skill.id}`, body = `${folder}/${CONTENT_PACKAGE_FILES.body}`;
    files[body] = skill.body ?? `按 ${skill.id} 的做法完成这件事。\n`;
    const resources = Object.entries(skill.resources ?? {}).map(([path, text]) => {
      files[`${folder}/${path}`] = text;
      return { path: `${folder}/${path}`, role: roleOf(path), media_type: "text/markdown", bytes: Buffer.byteLength(text), sha256: sha256(text) };
    });
    return { skill_id: skill.id, version: skill.version ?? 1, name: skill.name ?? skill.id, summary: `${skill.name ?? skill.id}的做法`, tools: [],
      description: `用户要做${skill.name ?? skill.id}时使用。`, applies_to: skill.applies_to ?? "both", body, ...(resources.length ? { resources } : {}),
      ...(skill.connector_categories ? { connector_categories: skill.connector_categories } : {}) };
  });
  const manifest = { plugin_uuid: options.pluginId ?? CONTENT_PLUGIN_ID, ...(options.version ? { summary: "Revision " + options.version } : {}), name: "会议技能", kind: "content",
    publisher: { publisher_id: publisher }, entrypoints: [], permissions: [], capabilities: { provides: [] },
    artifacts: { produces: [], consumes: [] }, ui: { contributions: [] }, methods,
    ...(options.scope === "home" ? { runtime: { scope: "home" } } : {}),
    ...(options.requires ? { requires: options.requires } : {}) } as PluginManifest;
  return { manifest, files };
}

export function contentPayload(manifest: PluginManifest, files: Record<string, string>): PluginPackagePayload {
  const all = { ...files, [CONTENT_PACKAGE_FILES.manifest]: JSON.stringify(manifest) };
  return { manifest, files: Object.entries(all).map(([path, text]) => ({ path, content_base64: Buffer.from(text).toString("base64") })) };
}

/**
 * A content package in the format, its files in path order as the packaging tools write them (the Host keeps a package's files in that
 * order); `change` edits its files and Manifest before it is assembled.
 */
export function contentBundle(publisher: ReturnType<typeof packageAuthor>, options: ContentPackageOptions = {},
  change?: (files: Record<string, string>, manifest: PluginManifest) => void): PluginPackageBundle {
  const { manifest, files } = contentPackageParts(publisher.label, options);
  change?.(files, manifest);
  const payload = contentPayload(manifest, files);
  return { payload: { ...payload, files: [...payload.files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0) } };
}

/** Assemble a deliberately malformed payload to exercise the host's own validation. */
export function rawBundle(payload: PluginPackagePayload): PluginPackageBundle {
  return { payload };
}
