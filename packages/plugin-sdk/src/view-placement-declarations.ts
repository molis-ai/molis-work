import { textRefProblems } from "./ui/text-lookup.js";
import { isRecord } from "./json-value.js";
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { UI_VIEW_GROUPS, UI_VIEW_RAILS, type UiIconDeclaration, type UiViewDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import { PLUGIN_ICON_NAMES } from "./ui/html.js";
import { isSafePackagedSvgPath } from "./ui/svg-sanitize.js";

// The checks for where a view says its plugin is listed, made new and started from (W5-06 2b): its icon, its rail `group`,
// what it `creates` and its project home `start`. Only a view that opens its plugin from the rail (`navigator`, `island`) may say
// the last three; its rail place (`rail`) and Dock default (`pinned_default`) are a `navigator` view's alone, and the read action
// that gives a settings page its data (`settings_data`) a `settings` view's (W5-02 PR-D), and the one that gives a stage its data
// (`stage_data`) the view's that opens the stage, under the same rule (T-133).
// Returns every problem and never throws, appended after the older view checks.

const words = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
const GROUPS: ReadonlySet<string> = new Set(UI_VIEW_GROUPS);
const RAILS: ReadonlySet<string> = new Set(UI_VIEW_RAILS);
// T-362 (BL-543, S-47): a settings page's own address parameters. The default (`project`) and the shell's entry parameters
// (`settings`, `settingsPath`, `embed`) belong to the shell; the lists are explicit and bounded.
const ADDRESS_QUERY_LIMIT = 8, ADDRESS_HASH_LIMIT = 8;
const ADDRESS_QUERY_NAME = /^[A-Za-z0-9_-]{1,32}$/u;
const ADDRESS_HASH = /^#[A-Za-z0-9][A-Za-z0-9._~-]{0,31}$/u;
const ADDRESS_RESERVED_QUERY = new Set(["project", "settings", "settingsPath", "embed", "checks_folder"]);
const TOOLBAR_ACTION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
const TOOLBAR_EVENT_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const SINGLE_LINE_CONTROL = /[\u0000-\u001f\u007f]/u;

/** Validates a platform sprite icon name or packaged `{ svg_path }` icon declaration (S11, C-03). Postel-tolerant of unknown keys on objects. */
export function uiIconDeclarationProblems(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (typeof value === "string") {
    if (!words(value)) return [`${label} must be a platform icon name or { svg_path }`];
    if (!(PLUGIN_ICON_NAMES as readonly unknown[]).includes(value)) return [`${label} ${JSON.stringify(value)} is not in the platform icon set`];
    return [];
  }
  if (isRecord(value)) {
    if (!isSafePackagedSvgPath(value.svg_path)) {
      return [`${label}.svg_path must be a relative .svg path inside the package without traversal or special characters (C-03)`];
    }
    return [];
  }
  return [`${label} must be a platform icon name or { svg_path }`];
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
  problems.push(...uiIconDeclarationProblems(view.icon, `View ${id} icon`));
  const opens = view.slot === "navigator" || view.slot === "island";
  if (Object.hasOwn(view, "title_en")) problems.push(`View ${id} does not accept title_en; declare title_text and add dictionary entries`);
  if (view.group !== undefined && !opens) problems.push(`View ${id} group is only allowed on navigator or island views`);
  if (view.group !== undefined && !GROUPS.has(String(view.group))) {
    problems.push(`View ${id} group ${String(view.group)} is not a workbench group (${UI_VIEW_GROUPS.join(", ")})`);
  }
  for (const field of ["rail", "pinned_default"] as const) {
    if (view[field] !== undefined && view.slot !== "navigator") problems.push(`View ${id} ${field} is only allowed on navigator views`);
  }
  if (view.rail !== undefined && !RAILS.has(String(view.rail))) problems.push(`View ${id} rail ${String(view.rail)} must be one of ${UI_VIEW_RAILS.join(" or ")}`);
  if (view.pinned_default !== undefined && view.pinned_default !== true) problems.push(`View ${id} pinned_default must be true`);
  if (view.settings_overview !== undefined) {
    const overview = view.settings_overview;
    const word = (value: unknown) => textRefProblems(value).length === 0;
    if (view.slot !== "settings" || !isRecord(overview) || !word(overview.description)
      || !Array.isArray(overview.sections) || !overview.sections.every(section =>
        isRecord(section) && word(section.title) && (section.label === undefined || word(section.label))
        && (section.note === undefined || word(section.note)) && Array.isArray(section.rows)
        && section.rows.every((row: unknown) => isRecord(row) && word(row.name) && word(row.hint)))
      || overview.projects !== undefined && (!isRecord(overview.projects) || !word(overview.projects.title) || !word(overview.projects.hint)))
      problems.push(`View ${id} settings_overview may only declare read-only sections and project picker text for settings views`);
  }
  if (view.settings_runtimes !== undefined) {
    if (view.slot !== "settings") problems.push(`View ${id} settings_runtimes is only allowed on settings views`);
    if (view.settings_runtimes !== true) problems.push(`View ${id} settings_runtimes must be true`);
  }
  if (view.settings_mcp_connections !== undefined) {
    if (view.slot !== "settings") problems.push(`View ${id} settings_mcp_connections is only allowed on settings views`);
    if (view.settings_mcp_connections !== true) problems.push(`View ${id} settings_mcp_connections must be true`);
  }
  if (view.settings_checks !== undefined) {
    if (view.slot !== "settings") problems.push(`View ${id} settings_checks is only allowed on settings views`);
    if (view.settings_checks !== true) problems.push(`View ${id} settings_checks must be true`);
  }
  const address: unknown = view.settings_address;
  if (address !== undefined) {
    if (view.slot !== "settings") problems.push(`View ${id} settings_address is only allowed on settings views`);
    if (!isRecord(address)) problems.push(`View ${id} settings_address must be an object`);
    else {
      for (const key of Object.keys(address)) if (key !== "query" && key !== "hash") problems.push(`View ${id} settings_address may only declare query and hash`);
      const query = address.query;
      if (query !== undefined) {
        if (!Array.isArray(query) || query.some(item => typeof item !== "string")) problems.push(`View ${id} settings_address.query must be an array of parameter names`);
        else {
          if (query.length > ADDRESS_QUERY_LIMIT) problems.push(`View ${id} settings_address.query allows at most ${ADDRESS_QUERY_LIMIT} parameter names`);
          const seen = new Set<string>();
          for (const name of query) {
            if (!ADDRESS_QUERY_NAME.test(name)) problems.push(`View ${id} settings_address.query parameter ${name} is invalid ([A-Za-z0-9_-]{1,32})`);
            else if (ADDRESS_RESERVED_QUERY.has(name)) problems.push(`View ${id} settings_address.query cannot declare reserved shell parameter ${name}`);
            else if (seen.has(name)) problems.push(`View ${id} settings_address.query declares ${name} more than once`);
            seen.add(name);
          }
        }
      }
      const hash = address.hash;
      if (hash !== undefined) {
        if (!Array.isArray(hash) || hash.some(item => typeof item !== "string")) problems.push(`View ${id} settings_address.hash must be an array of fragments`);
        else {
          if (hash.length > ADDRESS_HASH_LIMIT) problems.push(`View ${id} settings_address.hash allows at most ${ADDRESS_HASH_LIMIT} fragments`);
          const seen = new Set<string>();
          for (const fragment of hash) {
            if (!ADDRESS_HASH.test(fragment)) problems.push(`View ${id} settings_address.hash fragment ${fragment} is invalid (must match #[A-Za-z0-9][A-Za-z0-9._~-]{0,31})`);
            else if (seen.has(fragment)) problems.push(`View ${id} settings_address.hash declares ${fragment} more than once`);
            seen.add(fragment);
          }
        }
      }
    }
  }
  const data: unknown = view.settings_data;
  if (data !== undefined) {
    if (view.slot !== "settings") problems.push(`View ${id} settings_data is only allowed on settings views`);
    if (!isRecord(data) || !words(data.action)) problems.push(`View ${id} settings_data must declare action`);
    else if (!readables.has(data.action)) problems.push(`View ${id} settings_data references ${data.action}, which is not a read-only user query in this Manifest`);
  }
  const stage: unknown = view.stage_data;
  if (stage !== undefined) {
    if (view.slot !== "stage" && view.slot !== "navigator") problems.push(`View ${id} stage_data is only allowed on stage or navigator views`);
    if (!isRecord(stage) || !words(stage.action)) problems.push(`View ${id} stage_data must declare action`);
    else if (!readables.has(stage.action)) problems.push(`View ${id} stage_data references ${stage.action}, which is not a read-only user query in this Manifest`);
    if (isRecord(stage) && stage.frame_assets !== undefined) {
      const names = [stage.input, stage.read_input].filter(Array.isArray).flat();
      if (!isRecord(stage.frame_assets) || Object.entries(stage.frame_assets).some(([key, value]) =>
        !names.includes(key) || typeof value !== "string" || value.length > 2000)) {
        problems.push(`View ${view.view_id} stage_data.frame_assets must map declared string query parameters`);
      }
    }
    if (isRecord(stage) && stage.context !== undefined && (!Array.isArray(stage.context) || !stage.context.length
      || stage.context.some(key => key !== "creatable_kinds" && key !== "artifacts") || new Set(stage.context).size !== stage.context.length)) {
      problems.push(`View ${id} stage_data.context may only contain unique values from creatable_kinds and artifacts`);
    }
    if (isRecord(stage) && stage.object_action !== undefined && (!words(stage.object_action) || !readables.has(stage.object_action))) {
      problems.push(`View ${id} stage_data.object_action must reference a read-only user query in this Manifest`);
    }
  }
  const surfaces: unknown = view.stage_surfaces;
  if (surfaces !== undefined) {
    if (view.slot !== "stage" && view.slot !== "navigator") problems.push(`View ${id} stage_surfaces is only allowed on stage or navigator views`);
    if (!Array.isArray(surfaces) || surfaces.length === 0 || surfaces.some(surface => !words(surface))) problems.push(`View ${id} stage_surfaces must be a non-empty array of surface names`);
    else if (new Set(surfaces).size !== surfaces.length || surfaces.filter(surface => surface === "workbench").length !== 1) problems.push(`View ${id} stage_surfaces must be unique and include workbench once`);
  }
  const toolbarActions: unknown = view.toolbar_actions;
  if (toolbarActions !== undefined) {
    if (!Array.isArray(toolbarActions)) {
      problems.push(`View ${id} toolbar_actions must be an array`);
    } else {
      const seenActionIds = new Set<string>();
      for (let index = 0; index < toolbarActions.length; index += 1) {
        const entry = toolbarActions[index];
        const at = `View ${id} toolbar_actions[${index}]`;
        if (!isRecord(entry)) {
          problems.push(`${at} must be an object`);
          continue;
        }
        if (typeof entry.id !== "string" || !TOOLBAR_ACTION_ID.test(entry.id)) {
          problems.push(`${at}.id is invalid`);
        } else if (seenActionIds.has(entry.id)) {
          problems.push(`Duplicate ${at}.id: ${entry.id}`);
        } else {
          seenActionIds.add(entry.id);
        }
        if (typeof entry.label_text === "string") {
          if (!words(entry.label_text) || SINGLE_LINE_CONTROL.test(entry.label_text)) {
            problems.push(`${at}.label_text must be non-empty single-line text`);
          }
        } else if (!isRecord(entry.label_text)) {
          problems.push(`${at}.label_text must be non-empty single-line text or a TextRef`);
        }
        problems.push(...uiIconDeclarationProblems(entry.icon, `${at}.icon`));
        const hasActionId = entry.action_id !== undefined;
        const hasEvent = entry.event !== undefined;
        if (!hasActionId && !hasEvent) {
          problems.push(`${at} must declare action_id or event`);
        }
        if (hasActionId) {
          if (!words(entry.action_id)) {
            problems.push(`${at}.action_id must be a non-empty action ID`);
          } else if (declaredActions && !declaredActions.has(entry.action_id)) {
            problems.push(`${at}.action_id references undeclared action ${entry.action_id}`);
          }
        }
        if (hasEvent && (typeof entry.event !== "string" || !TOOLBAR_EVENT_NAME.test(entry.event))) {
          problems.push(`${at}.event is invalid`);
        }
      }
    }
  }
  for (const field of ["creates", "start"] as const) {
    if (Object.hasOwn(view, field)) problems.push(`View ${id} no longer accepts ${field}; ${field === "creates" ? "declare creatable kinds on content station create: { title }" : "declare start on intake.start"}`);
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
    .map(view => `View ${view.view_id} ${view.stage_data !== undefined ? "stage_data" : "stage_surfaces"} is only allowed on the stage-opening view (${opening?.view_id ?? "none"})`);
}
