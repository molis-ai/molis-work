import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { isRecord } from "./json-value.js";

/**
 * Validates optional Manifest `file_handlers` declarations (S07).
 * Postel-tolerant: unknown keys on handler entries are ignored so future extensions remain forward-compatible.
 * Validates extension syntax, MIME syntax, and references to declared views (`ui.views[]`) and actions (`actions[]`).
 */

const FILE_EXTENSION_PATTERN = /^\.[a-z0-9][a-z0-9.+-]{0,31}$/u;
const MIME_TYPE_PATTERN = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/(?:\*|[a-z0-9][a-z0-9!#$&^_.+-]{0,127})$/u;

export const isValidFileHandlerExtension = (value: unknown): value is string =>
  typeof value === "string" && FILE_EXTENSION_PATTERN.test(value);

export const isValidFileHandlerMimeType = (value: unknown): value is string =>
  typeof value === "string" && MIME_TYPE_PATTERN.test(value);

export function fileHandlerDeclarationProblems(manifest: PluginManifest): string[] {
  const handlers: unknown = manifest.file_handlers;
  if (handlers === undefined) return [];
  if (!Array.isArray(handlers)) return ["file_handlers 必须为数组"];

  const declaredViews = new Set((manifest.ui?.views ?? []).filter(isRecord).map(view => view.view_id).filter((id): id is string => typeof id === "string" && id.trim().length > 0));
  const declaredActions = new Set((manifest.actions ?? []).filter(isRecord).map(action => action.capability_id).filter((id): id is string => typeof id === "string" && id.trim().length > 0));
  const problems: string[] = [];

  for (let index = 0; index < handlers.length; index += 1) {
    const entry = handlers[index];
    const at = `file_handlers[${index}]`;
    if (!isRecord(entry)) {
      problems.push(`${at} 必须为对象`);
      continue;
    }

    let hasMatcher = false;
    if (entry.extensions !== undefined) {
      if (!Array.isArray(entry.extensions) || entry.extensions.length === 0) {
        problems.push(`${at}.extensions 必须为非空数组`);
      } else {
        for (const ext of entry.extensions) {
          if (!isValidFileHandlerExtension(ext)) {
            problems.push(`${at}.extensions 包含无效扩展名 ${JSON.stringify(ext)}（须以 . 开头的小写扩展名）`);
          }
        }
        hasMatcher = true;
      }
    }

    if (entry.mime_types !== undefined) {
      if (!Array.isArray(entry.mime_types) || entry.mime_types.length === 0) {
        problems.push(`${at}.mime_types 必须为非空数组`);
      } else {
        for (const mime of entry.mime_types) {
          if (!isValidFileHandlerMimeType(mime)) {
            problems.push(`${at}.mime_types 包含无效 MIME 类型 ${JSON.stringify(mime)}`);
          }
        }
        hasMatcher = true;
      }
    }

    if (!hasMatcher) {
      problems.push(`${at} 至少需要声明 extensions 或 mime_types 之一`);
    }

    let hasTarget = false;
    if (entry.preview_view !== undefined) {
      hasTarget = true;
      if (typeof entry.preview_view !== "string" || !entry.preview_view.trim()) {
        problems.push(`${at}.preview_view 必须为非空视图 ID`);
      } else if (!declaredViews.has(entry.preview_view)) {
        problems.push(`${at}.preview_view 指向未在 ui.views 中声明的视图 ${entry.preview_view}`);
      }
    }

    if (entry.import_action !== undefined) {
      hasTarget = true;
      if (typeof entry.import_action !== "string" || !entry.import_action.trim()) {
        problems.push(`${at}.import_action 必须为非空动作 ID`);
      } else if (!declaredActions.has(entry.import_action)) {
        problems.push(`${at}.import_action 指向未在 actions 中声明的动作 ${entry.import_action}`);
      }
    }

    if (entry.extract_action !== undefined) {
      hasTarget = true;
      if (typeof entry.extract_action !== "string" || !declaredActions.has(entry.extract_action)) {
        problems.push(`${at}.extract_action must reference a declared action`);
      }
    }
    if (entry.skip_directories !== undefined && (!entry.extract_action || !Array.isArray(entry.skip_directories)
      || entry.skip_directories.some(name => typeof name !== "string" || !name || name === "." || name === ".." || /[\/\\\0]/u.test(name)))) {
      problems.push(`${at}.skip_directories must name individual directories of an extract_action`);
    }

    if (entry.export_action !== undefined) {
      hasTarget = true;
      if (typeof entry.export_action !== "string" || !entry.export_action.trim()) {
        problems.push(`${at}.export_action 必须为非空动作 ID`);
      } else if (!declaredActions.has(entry.export_action)) {
        problems.push(`${at}.export_action 指向未在 actions 中声明的动作 ${entry.export_action}`);
      }
    }

    if (!hasTarget) {
      problems.push(`${at} 至少需要声明 preview_view、extract_action、import_action 或 export_action 之一`);
    }
  }

  return problems;
}
