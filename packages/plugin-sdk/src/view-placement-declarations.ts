import { textRefProblems } from "./ui/text-ref.js";
import { isRecord } from "./json-value.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { UI_VIEW_GROUPS, UI_VIEW_HUES, UI_VIEW_RAILS, type UiIconDeclaration, type UiViewDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import { PLUGIN_ICON_NAMES } from "./ui/icon-names.js";
import { isSafePackagedSvgPath } from "./ui/svg-sanitize.js";

// The checks for where a view says its plugin is listed, made new and started from (W5-06 2b): its icon, its tab-strip `hue` (PG-075), its rail `group`,
// what it `creates` and its project home `start`. Only a view that opens its plugin from the rail (`navigator`, `island`) may say
// the last three; its rail place (`rail`) and Dock default (`pinned_default`) are a `navigator` view's alone, and the read action
// that gives a settings page its data (`settings_data`) a `settings` view's (W5-02 PR-D), and the one that gives a stage its data
// (`stage_data`) the view's that opens the stage, under the same rule (T-133).
// Returns every problem and never throws, appended after the older view checks.

const words = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const GROUPS: ReadonlySet<string> = new Set(UI_VIEW_GROUPS);
const RAILS: ReadonlySet<string> = new Set(UI_VIEW_RAILS);
const HUES: ReadonlySet<string> = new Set(UI_VIEW_HUES);
// T-362 (BL-543, S-47): a settings page's own address parameters. The default (`project`) and the shell's entry parameters
// (`settings`, `settingsPath`, `embed`) belong to the shell; the lists are explicit and bounded.
const ADDRESS_QUERY_LIMIT = 8, ADDRESS_HASH_LIMIT = 8;
const ADDRESS_QUERY_NAME = /^[A-Za-z0-9_-]{1,32}$/u;
const ADDRESS_HASH = /^#[A-Za-z0-9][A-Za-z0-9._~-]{0,31}$/u;
const ADDRESS_RESERVED_QUERY = new Set(["project", "settings", "settingsPath", "embed"]);
const TOOLBAR_ACTION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
const TOOLBAR_EVENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SINGLE_LINE_CONTROL = /[\u0000-\u001f\u007f]/u;

/** Validates a platform sprite icon name or packaged `{ svg_path }` icon declaration (S11, C-03). Postel-tolerant of unknown keys on objects. */
export function uiIconDeclarationProblems(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (typeof value === "string") {
    if (!words(value)) return [`${label} 必须是平台图标名或 { svg_path }`];
    if (!(PLUGIN_ICON_NAMES as readonly unknown[]).includes(value)) return [`${label} ${JSON.stringify(value)} 不在平台图标集里`];
    return [];
  }
  if (isRecord(value)) {
    if (!isSafePackagedSvgPath(value.svg_path)) {
      return [`${label}.svg_path 必须是包内相对 .svg 路径，不能越根或包含特殊字符（C-03）`];
    }
    return [];
  }
  return [`${label} 必须是平台图标名或 { svg_path }`];
}

function packagedSvgPathOf(icon: UiIconDeclaration | undefined): string | null {
  if (!isRecord(icon)) return null;
  return isSafePackagedSvgPath(icon.svg_path) ? icon.svg_path : null;
}

/** Collect the package files for icons and service marks once, even when several declarations share one. */
export function manifestSvgIconPaths(manifest: Pick<PluginManifest, "ui" | "connection_services">): string[] {
  const paths = new Set<string>();
  const add = (icon: unknown): void => {
    const found = packagedSvgPathOf(icon as UiIconDeclaration | undefined);
    if (found) paths.add(found);
  };
  add(manifest.ui?.icon);
  if (Array.isArray(manifest.connection_services)) for (const service of manifest.connection_services) add(service?.mark);
  for (const view of Array.isArray(manifest.ui?.views) ? manifest.ui.views : []) {
    if (!isRecord(view)) continue;
    add(view.icon);
    if (Array.isArray(view.toolbar_actions)) {
      for (const action of view.toolbar_actions) {
        if (isRecord(action)) add(action.icon);
      }
    }
  }
  return [...paths];
}
/** The station ids the Manifest's own actions can create (`workflow_content` with the `create` role). */
/** The ids of the Manifest's own actions a settings page may read its data with: unique, a query that only reads, for the person. */
export function settingsReadActions(parsed: PluginManifest): ReadonlySet<string> {
  // Entries that are not objects are the shape rules' to report; this cross-declaration read skips them rather than throwing (W1-04).
  const actions = Array.isArray(parsed.actions) ? parsed.actions.filter((action): boolean => isRecord(action)) : [];
  const counts = new Map<string, number>();
  for (const action of actions) counts.set(action.capability_id, (counts.get(action.capability_id) ?? 0) + 1);
  return new Set(actions.filter(action => counts.get(action.capability_id) === 1 && action.operation === "query" && isRecord(action.action)
    && action.action.effect === "read" && Array.isArray(action.action.audiences) && action.action.audiences.includes("user"))
    .map(action => action.capability_id));
}

export function viewPlacementProblems(view: UiViewDeclaration, readables: ReadonlySet<string>, declaredActions?: ReadonlySet<string>): string[] {
  const problems: string[] = [];
  const id = view.view_id;
  problems.push(...uiIconDeclarationProblems(view.icon, `视图 ${id} 的 icon`));
  if (view.hue !== undefined && (typeof view.hue !== "string" || !HUES.has(view.hue))) problems.push(`视图 ${id} 的 hue ${String(view.hue)} 不是设计系统的颜色名（${UI_VIEW_HUES.join("、")}）`);
  const opens = view.slot === "navigator" || view.slot === "island";
  if (Object.hasOwn(view, "title_en")) problems.push(`视图 ${id} 不接收 title_en：请声明 title_text 并在语言文件中写词`);
  if (view.group !== undefined && !opens) problems.push(`视图 ${id} 的 group 只用于 navigator 或 island 视图`);
  if (view.group !== undefined && !GROUPS.has(String(view.group))) {
    problems.push(`视图 ${id} 的 group ${String(view.group)} 不是工作台的分组（${UI_VIEW_GROUPS.join("、")}）`);
  }
  for (const field of ["rail", "pinned_default"] as const) {
    if (view[field] !== undefined && view.slot !== "navigator") problems.push(`视图 ${id} 的 ${field} 只用于 navigator 视图`);
  }
  if (view.rail !== undefined && !RAILS.has(String(view.rail))) problems.push(`视图 ${id} 的 rail ${String(view.rail)} 不是 ${UI_VIEW_RAILS.join(" 或 ")}`);
  if (view.pinned_default !== undefined && view.pinned_default !== true) problems.push(`视图 ${id} 的 pinned_default 只能是 true`);
  if (view.settings_overview !== undefined) {
    const overview = view.settings_overview;
    const word = (value: unknown) => textRefProblems(value).length === 0;
    if (view.slot !== "settings" || !isRecord(overview) || !word(overview.description)
      || !Array.isArray(overview.sections) || !overview.sections.every(section =>
        isRecord(section) && word(section.title) && (section.label === undefined || word(section.label))
        && (section.note === undefined || word(section.note)) && Array.isArray(section.rows)
        && section.rows.every((row: unknown) => isRecord(row) && word(row.name) && word(row.hint)))
      || overview.projects !== undefined && (!isRecord(overview.projects) || !word(overview.projects.title) || !word(overview.projects.hint)))
      problems.push(`视图 ${id} 的 settings_overview 只可为设置页声明只读分组和项目选择文字`);
  }
  if (view.settings_runtimes !== undefined) {
    if (view.slot !== "settings") problems.push(`视图 ${id} 的 settings_runtimes 只用于 settings 视图`);
    if (view.settings_runtimes !== true) problems.push(`视图 ${id} 的 settings_runtimes 只能是 true`);
  }
  if (view.settings_mcp_connections !== undefined) {
    if (view.slot !== "settings") problems.push(`视图 ${id} 的 settings_mcp_connections 只用于 settings 视图`);
    if (view.settings_mcp_connections !== true) problems.push(`视图 ${id} 的 settings_mcp_connections 只能是 true`);
  }
  const address: unknown = view.settings_address;
  if (address !== undefined) {
    if (view.slot !== "settings") problems.push(`视图 ${id} 的 settings_address 只用于 settings 视图`);
    if (!isRecord(address)) problems.push(`视图 ${id} 的 settings_address 必须是对象`);
    else {
      for (const key of Object.keys(address)) if (key !== "query" && key !== "hash") problems.push(`视图 ${id} 的 settings_address 只能写 query 与 hash`);
      const query = address.query;
      if (query !== undefined) {
        if (!Array.isArray(query) || query.some(item => typeof item !== "string")) problems.push(`视图 ${id} 的 settings_address.query 必须是参数名数组`);
        else {
          if (query.length > ADDRESS_QUERY_LIMIT) problems.push(`视图 ${id} 的 settings_address.query 最多 ${ADDRESS_QUERY_LIMIT} 个参数名`);
          const seen = new Set<string>();
          for (const name of query) {
            if (!ADDRESS_QUERY_NAME.test(name)) problems.push(`视图 ${id} 的 settings_address.query 的参数名 ${name} 不合法（[A-Za-z0-9_-]{1,32}）`);
            else if (ADDRESS_RESERVED_QUERY.has(name)) problems.push(`视图 ${id} 的 settings_address.query 不能声明 ${name}（外壳的默认或入口参数）`);
            else if (seen.has(name)) problems.push(`视图 ${id} 的 settings_address.query 重复声明了 ${name}`);
            seen.add(name);
          }
        }
      }
      const hash = address.hash;
      if (hash !== undefined) {
        if (!Array.isArray(hash) || hash.some(item => typeof item !== "string")) problems.push(`视图 ${id} 的 settings_address.hash 必须是片段数组`);
        else {
          if (hash.length > ADDRESS_HASH_LIMIT) problems.push(`视图 ${id} 的 settings_address.hash 最多 ${ADDRESS_HASH_LIMIT} 个片段`);
          const seen = new Set<string>();
          for (const fragment of hash) {
            if (!ADDRESS_HASH.test(fragment)) problems.push(`视图 ${id} 的 settings_address.hash 的片段 ${fragment} 不合法（以 # 起头，[A-Za-z0-9][A-Za-z0-9._~-]{0,31}）`);
            else if (seen.has(fragment)) problems.push(`视图 ${id} 的 settings_address.hash 重复声明了 ${fragment}`);
            seen.add(fragment);
          }
        }
      }
    }
  }
  const data: unknown = view.settings_data;
  if (data !== undefined) {
    if (view.slot !== "settings") problems.push(`视图 ${id} 的 settings_data 只用于 settings 视图`);
    if (!isRecord(data) || !words(data.action)) problems.push(`视图 ${id} 的 settings_data 必须写明 action`);
    else if (!readables.has(data.action)) problems.push(`视图 ${id} 的 settings_data 指向 ${data.action}，本 Manifest 没有这个只读、面向用户（audience user）的查询动作`);
  }
  const stage: unknown = view.stage_data;
  if (stage !== undefined) {
    if (view.slot !== "stage" && view.slot !== "navigator") problems.push(`视图 ${id} 的 stage_data 只用于打开舞台的视图（stage 或 navigator）`);
    if (!isRecord(stage) || !words(stage.action)) problems.push(`视图 ${id} 的 stage_data 必须写明 action`);
    else if (!readables.has(stage.action)) problems.push(`视图 ${id} 的 stage_data 指向 ${stage.action}，本 Manifest 没有这个只读、面向用户（audience user）的查询动作`);
    if (isRecord(stage) && stage.frame_assets !== undefined) {
      const names = [stage.input, stage.read_input].filter(Array.isArray).flat();
      if (!isRecord(stage.frame_assets) || Object.entries(stage.frame_assets).some(([key, value]) =>
        !names.includes(key) || typeof value !== "string" || value.length > 2000)) {
        problems.push(`视图 ${view.view_id} 的 stage_data.frame_assets 必须是已声明的字符串查询参数`);
      }
    }
    if (isRecord(stage) && stage.context !== undefined && (!Array.isArray(stage.context) || !stage.context.length
      || stage.context.some(key => key !== "creatable_kinds" && key !== "artifacts") || new Set(stage.context).size !== stage.context.length)) {
      problems.push(`视图 ${id} 的 stage_data.context 只能选择 creatable_kinds 和 artifacts，各一次`);
    }
    if (isRecord(stage) && stage.object_action !== undefined && (!words(stage.object_action) || !readables.has(stage.object_action))) {
      problems.push(`视图 ${id} 的 stage_data.object_action 必须指向本 Manifest 只读、面向用户（audience user）的查询动作`);
    }
  }
  const surfaces: unknown = view.stage_surfaces;
  if (surfaces !== undefined) {
    if (view.slot !== "stage" && view.slot !== "navigator") problems.push(`视图 ${id} 的 stage_surfaces 只用于打开舞台的视图（stage 或 navigator）`);
    if (!Array.isArray(surfaces) || surfaces.length === 0 || surfaces.some(surface => !words(surface))) problems.push(`视图 ${id} 的 stage_surfaces 必须是非空的表面名数组`);
    else if (new Set(surfaces).size !== surfaces.length || surfaces.filter(surface => surface === "workbench").length !== 1) problems.push(`视图 ${id} 的 stage_surfaces 不能重复，且必须包含 workbench 一次`);
  }
  const toolbarActions: unknown = view.toolbar_actions;
  if (toolbarActions !== undefined) {
    if (!Array.isArray(toolbarActions)) {
      problems.push(`视图 ${id} 的 toolbar_actions 必须为数组`);
    } else {
      const seenActionIds = new Set<string>();
      for (let index = 0; index < toolbarActions.length; index += 1) {
        const entry = toolbarActions[index];
        const at = `视图 ${id} 的 toolbar_actions[${index}]`;
        if (!isRecord(entry)) {
          problems.push(`${at} 必须为对象`);
          continue;
        }
        if (typeof entry.id !== "string" || !TOOLBAR_ACTION_ID.test(entry.id)) {
          problems.push(`${at}.id 不合法`);
        } else if (seenActionIds.has(entry.id)) {
          problems.push(`${at}.id 重复：${entry.id}`);
        } else {
          seenActionIds.add(entry.id);
        }
        if (typeof entry.label_text === "string") {
          if (!words(entry.label_text) || SINGLE_LINE_CONTROL.test(entry.label_text)) {
            problems.push(`${at}.label_text 必须是非空单行文字`);
          }
        } else if (!isRecord(entry.label_text)) {
          problems.push(`${at}.label_text 必须是非空单行文字或 TextRef`);
        }
        problems.push(...uiIconDeclarationProblems(entry.icon, `${at}.icon`));
        const hasActionId = entry.action_id !== undefined;
        const hasEvent = entry.event !== undefined;
        if (!hasActionId && !hasEvent) {
          problems.push(`${at} 至少需要声明 action_id 或 event 之一`);
        }
        if (hasActionId) {
          if (!words(entry.action_id)) {
            problems.push(`${at}.action_id 必须为非空动作 ID`);
          } else if (declaredActions && !declaredActions.has(entry.action_id)) {
            problems.push(`${at}.action_id 指向未在 actions 中声明的动作 ${entry.action_id}`);
          }
        }
        if (hasEvent && (typeof entry.event !== "string" || !TOOLBAR_EVENT_NAME.test(entry.event))) {
          problems.push(`${at}.event 不合法`);
        }
      }
    }
  }
  for (const field of ["creates", "start"] as const) {
    if (Object.hasOwn(view, field)) problems.push(`视图 ${id} 不再声明 ${field}：${field === "creates" ? "能新建的种类写在内容站的 create: { title }" : "起点写在创建入口的 intake.start"}（contract-design §2.3、§2.4）`);
  }
  return problems;
}

/**
 * A stage's data is the view's that opens the stage: the `stage` view, else the first `navigator` view, as the workbench opens it. Any
 * other view that says `stage_data` would never be read, so the Manifest is refused instead (T-133).
 */
export function stageDataPlacementProblems(views: readonly UiViewDeclaration[]): string[] {
  const opening = views.find(view => view.slot === "stage") ?? views.find(view => view.slot === "navigator");
  return views.filter(view => (view.stage_data !== undefined || view.stage_surfaces !== undefined) && view !== opening && (view.slot === "stage" || view.slot === "navigator"))
    .map(view => `视图 ${view.view_id} 的 ${view.stage_data !== undefined ? "stage_data" : "stage_surfaces"} 只用于打开舞台的视图（${opening?.view_id ?? "无"}）`);
}
