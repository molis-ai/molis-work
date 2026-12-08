import { SKILL_SETTINGS_CLIENT_SCRIPT } from "./settings-skills.js";
import { KIT_SETTINGS_LOADER_SCRIPT } from "./settings-kit.js";
import { CHARACTERS_SETTINGS_LOADER_SCRIPT } from "./characters/client-asset.js";
import { SKILL_SETTINGS_STYLES } from "./styles/settings-skills.js";
import {SYNC_INDICATOR_SCRIPT} from './sync-indicator.js';
import { PLATFORM_AREA_STYLES } from "./styles/platform-area.js";
import { CONNECTION_NEED_AREA_STYLES } from "./styles/connection-need-area.js";
import { PACKAGE_INSTALL_AREA_STYLES } from "./styles/package-install-area.js";
import {readFileSync} from 'node:fs';
import { appearanceClientSource } from "./appearance-document.js";
import { FUNCTIONS_STYLES } from "./judgment-rules/styles.js";
import { CONTROL_CLIENT_SCRIPT as UI_REQUEST_CLIENT_SCRIPT } from "./scripts/control.js";
import { SIDE_PANEL_STYLES, SIDE_LINKS_SCRIPT } from "./side-panel.js";
import { SIDE_BROWSER_STYLES, SIDE_BROWSER_SCRIPT } from "./side-panel-browser.js";
import { SIDE_COMPUTER_STYLES, SIDE_COMPUTER_SCRIPT } from "./side-panel-computer.js";
import { SIDE_FILES_STYLES } from "./side-panel-files.js";
import { SIDE_HELP_SCRIPT } from "./side-panel-help.js";
import { MATERIALS_STAGE_STYLES } from "./materials-stage.js";
import { COMPANION_PANEL_STYLES } from "./styles/companion-panels.js";
import { MODEL_SETTINGS_CLIENT_SCRIPT } from "./scripts/settings-models.js";
import { AGENT_REVIEW_STYLES } from "./agent-review-surface.js";
import { MODEL_SETTINGS_STYLES } from "./styles/settings-models.js";
import { LOCAL_DIRECTORY_SETTINGS_STYLES } from "./settings-local-directories.js";
import { WEB_SEARCH_SETTINGS_CLIENT_SCRIPT, WEB_SEARCH_SETTINGS_STYLES } from "./settings-web-search.js";
import { CONNECTOR_EXPERIENCE_STYLES } from "./styles/settings-connectors.js";
import { MEMORY_SETTINGS_STYLES } from "./styles/settings-memory.js";
import { KNOWLEDGE_PICKER_STYLES, KNOWLEDGE_SETTINGS_STYLES } from "./styles/settings-knowledge.js";
import { PLUGIN_TRUST_SETTINGS_STYLES } from "./styles/settings-plugins.js";
import {
  CONTEXT_TOOLBAR_STYLES,
  COSS_CONTROL_STYLES,
  PLUGIN_COSS_CONTROL_STYLES,
  PLUGIN_FOUNDATION_STYLES,
  CRAFT_FINISH_STYLES,
  DIFF_VIEW_STYLES,
  FOLLOW_STYLES,
  HIDDEN_SCROLLBAR_STYLES,
  COPY_FEEDBACK_STYLES,
  FIELD_FIT_STYLES,
  MEDIA_ZOOM_STYLES,
  PLUGIN_MOTION_STYLES,
  NUMBER_STYLES,
  OVERFLOW_FADE_STYLES,
  SHOW_MORE_STYLES,
  STREAM_TEXT_STYLES,
  INTERACTION_DATE_STYLES,
  DROP_ZONE_CLIENT_SCRIPT, COMPOSER_LOADER_CLIENT_SCRIPT, COMPOSER_SWEEP_CLIENT_SCRIPT, COMPOSER_STYLES, SUBTASK_CONVERSATION_STYLES,
  INTERACTION_NUMBER_STYLES,
  INTERACTION_OPERATION_STYLES,
  INTERACTION_OPTION_STYLES,
  INTERACTION_QUESTION_STYLES,
  INTERACTION_REFERENCE_STYLES,
  INPUT_RECEIPTS_STYLES,
  INTERACTION_STEP_STYLES,
  INTERACTION_TEXTURE_STYLES,
  ITEM_ROW_STYLES,
  KEEP_EDITS_STYLES,
  SOURCE_LADDER_STYLES,
  MICRO_INTERACTION_STYLES,
  PRIMITIVE_STYLES,
  PRIMITIVE_PLUGIN_STYLES,
  SESSION_SOURCE_STYLES,
  WHO_STYLES,
  APPEARANCE_PARTS_STYLES,
  MATERIALS_RECOVERY_PARTS_STYLES,
  RECOVERY_PARTS_STYLES,
  CODING_BASICS_STYLES,
  CODE_TOKEN_STYLES,
  HOME_PAGE_ADOPTION_STYLES,
  PLUGIN_TYPEFACE_STYLES,
  TYPEFACE_STYLES,
  VISUAL_FOUNDATION_CLIENT_SCRIPT,
  VISUAL_FOUNDATION_PAGE_STYLES,
} from "@molis-ai/molis-work-design-system";
import { ARTIFACT_EMBED_STYLES, ARTIFACT_WORKBENCH_STYLES } from "./artifact-ui.js";
import {
  CLIENT_SCRIPT,
  MORE_STYLES,
  PROJECT_GUIDANCE_CLIENT_SCRIPT,
  PROJECT_GUIDANCE_SETTINGS_STYLES,
  RESPONSIVE_STYLES,
  RUNTIME_PLAN_CLIENT_SCRIPT,
  SETTINGS_IA_NAV_STYLES,
  SETTINGS_PLUGIN_ENABLE_CLIENT_SCRIPT,
  SETTINGS_PLUGIN_FRAME_CLIENT_SCRIPT,
  SETTINGS_STYLES,
  STYLES,
  WEB_SERVICE_SETTINGS_SCRIPT,
} from "./browser-assets.js";
import { PROJECT_SETTINGS_CLIENT_SCRIPT } from "./scripts/project-settings.js";
import { SETTINGS_VIEW_HEIGHT_CLIENT_SCRIPT } from "./scripts/settings-view-height.js";
import { SETTINGS_REREAD_CLIENT_SCRIPT } from "./scripts/settings-reread.js";
import { WRITE_CHECKERS_CLIENT_SCRIPT } from "./scripts/write-checkers-client.js";
import { PROJECT_DIRECTORIES_CLIENT_SCRIPT } from "./scripts/project-directories-client.js";
import { DETAIL_READING_STYLES } from "./styles/detail-reading.js";
import { APPEARANCE_NOTICE_STYLES } from "./styles/settings.js";
import { FOCUS_SECTION_STYLES } from "./styles/focus-sections.js";
import { PLUGIN_STAGE_FINISH_STYLES, PLUGIN_STAGE_LAYER_STYLES, PLUGIN_STAGE_STYLES } from "./styles/plugin-stage.js";
import { IMMERSIVE_DIRECTORY_STYLES } from "./styles/immersive-directory.js";
import { ARRIVAL_STYLES } from "./styles/arrival.js";
import { IMMERSIVE_NAVIGATION_STYLES } from "./styles/immersive-navigation.js";
import { GLOBAL_SEARCH_CONTENT_STYLES } from "./styles/global-search-content.js";
import { PLACEMENT_SLOT_STYLES, PLACEMENT_STYLES } from "./styles/placement.js";
import { LINEAR_DENSITY_STYLES } from "./styles/linear-density.js";
import { PROJECT_HOME_STYLES } from "./styles/project-home.js";
import { PROJECT_SETTINGS_PAGE_STYLES } from "./styles/project-settings-page.js";
import { PROJECT_DIRECTORIES_STYLES } from "./styles/project-directories.js";
import { SURFACE_LANGUAGE_STYLES } from "./styles/surface-language.js";
import { TAB_WORKSPACE_STYLES } from "./styles/tab-workspace.js";
import { CAPABILITIES_STYLES } from "./styles/capabilities.js";
import { NAVIGATION_FLOW_STYLES } from "./styles/navigation-flow.js";
import { TAB_GROUP_STYLES } from "./styles/tab-groups.js";
import { GLYPH_TAB_STYLES } from "./styles/glyph-tabs.js";
import { WORKBENCH_NAVIGATION_STYLES } from "./styles/workbench-navigation.js";
import { TASK_FLOAT_STYLES } from "./styles/task-float.js";
import { WORK_LINE_STYLES } from "./styles/work-line.js";
import { TOP_STRIP_STYLES } from "./styles/top-strip.js";
import { MAINLINE_WORKBENCH_STYLES } from "./styles/mainline-workbench.js";
import { PROMPT_SETTINGS_CLIENT_SCRIPT } from "./settings-prompts.js";
import { ASSISTANT_SETTINGS_CLIENT_SCRIPT } from "./settings-assistant.js";
import { LOCAL_DIRECTORY_SETTINGS_CLIENT_SCRIPT } from "./settings-local-directories.js";
import { MEMORY_SETTINGS_CLIENT_SCRIPT } from "./settings-memory.js";
import { WORK_RECORDS_SETTINGS_LOADER_SCRIPT } from "./settings-work-records.js";
import { PLUGIN_TRUST_SETTINGS_CLIENT_SCRIPT } from "./settings-plugins.js";
import { AGENT_DIAGNOSTICS_CLIENT_SCRIPT } from "./settings-agent-diagnostics.js";
import { SETTINGS_UPDATE_CLIENT_SCRIPT } from "./scripts/settings-update.js";
import { AUTHORIZATION_LAYOUT_STYLES } from "./assistant-permissions.js";
import { AUTHORIZATION_SETTINGS_STYLES } from "./settings-authorizations.js";
import { AUTOMATION_STYLES } from "./automation-recommendations.js";
import { AUTOMATION_RECOMMENDATIONS_LOADER, CAPABILITY_ASSET_LOADER } from "./scripts/client/automation-recommendations.js";
import { SESSIONS_SURFACE_STYLES } from "./sessions/styles.js";

/** Coss/texture/primitive/typeface overlay. Appended after page CSS so mw-* wins; source comments stay in source. */
const PAGE_CHROME_OVERLAY = `${COSS_CONTROL_STYLES}${SURFACE_LANGUAGE_STYLES}`;
const PAGE_PRIMITIVE_TAIL = `${INTERACTION_TEXTURE_STYLES}${PRIMITIVE_STYLES}${MICRO_INTERACTION_STYLES}${APPEARANCE_NOTICE_STYLES}`;
/** The pages that hold the rule editor (settings) and Feed's rule page (Workbench) also take the keep-edits parts. */
const KEEP_EDITS_TAIL = `${PAGE_PRIMITIVE_TAIL}${KEEP_EDITS_STYLES}${SOURCE_LADDER_STYLES}${APPEARANCE_PARTS_STYLES}${AUTHORIZATION_LAYOUT_STYLES}${AUTHORIZATION_SETTINGS_STYLES}${AUTOMATION_STYLES}`;
/** The Assistant's questions, action cards and next steps, where the Assistant is (the workbench and the project chooser). */
const ASSISTANT_INTERACTION_STYLES = `${INPUT_RECEIPTS_STYLES}${INTERACTION_QUESTION_STYLES}${INTERACTION_OPTION_STYLES}${INTERACTION_DATE_STYLES}${INTERACTION_NUMBER_STYLES}${INTERACTION_REFERENCE_STYLES}${INTERACTION_OPERATION_STYLES}${INTERACTION_STEP_STYLES}`;

/** Shared workbench presentation. Kept outside project HTML so the browser can reuse it. Settings opened inside a project draw
 *  here, so the settings pages' own sheets (the connectors' among them) are here as well as in the settings sheet. */
export function renderMolisWorkWorkbenchStylesheet(): string {
  return `${STYLES}${MORE_STYLES}${RESPONSIVE_STYLES}${VISUAL_FOUNDATION_PAGE_STYLES}${FOCUS_SECTION_STYLES}${ARTIFACT_EMBED_STYLES}${ARTIFACT_WORKBENCH_STYLES}${IMMERSIVE_NAVIGATION_STYLES}${IMMERSIVE_DIRECTORY_STYLES}${PROJECT_HOME_STYLES}${PLUGIN_STAGE_STYLES}${TAB_WORKSPACE_STYLES}${DETAIL_READING_STYLES}${PROJECT_GUIDANCE_SETTINGS_STYLES}${SETTINGS_STYLES}${SKILL_SETTINGS_STYLES}${LOCAL_DIRECTORY_SETTINGS_STYLES}${WEB_SEARCH_SETTINGS_STYLES}${MODEL_SETTINGS_STYLES}${MEMORY_SETTINGS_STYLES}${KNOWLEDGE_SETTINGS_STYLES}${PLUGIN_TRUST_SETTINGS_STYLES}${KNOWLEDGE_PICKER_STYLES}${PROJECT_SETTINGS_PAGE_STYLES}${PROJECT_DIRECTORIES_STYLES}${CONNECTOR_EXPERIENCE_STYLES}${CAPABILITIES_STYLES}${FUNCTIONS_STYLES}${PAGE_CHROME_OVERLAY}${LINEAR_DENSITY_STYLES}${KEEP_EDITS_TAIL}${RECOVERY_PARTS_STYLES}${CODING_BASICS_STYLES}${CODE_TOKEN_STYLES}${HOME_PAGE_ADOPTION_STYLES}${DIFF_VIEW_STYLES}${COMPANION_PANEL_STYLES}${AGENT_REVIEW_STYLES}${TYPEFACE_STYLES}${CRAFT_FINISH_STYLES}${ASSISTANT_INTERACTION_STYLES}${NAVIGATION_FLOW_STYLES}${TAB_GROUP_STYLES}${WORKBENCH_NAVIGATION_STYLES}${WORK_LINE_STYLES}${TOP_STRIP_STYLES}${MAINLINE_WORKBENCH_STYLES}${GLYPH_TAB_STYLES}${SIDE_PANEL_STYLES}${SIDE_BROWSER_STYLES}${SIDE_COMPUTER_STYLES}${SIDE_FILES_STYLES}${MATERIALS_STAGE_STYLES}${WHO_STYLES}${SESSION_SOURCE_STYLES}${SESSIONS_SURFACE_STYLES}${GLOBAL_SEARCH_CONTENT_STYLES}${PLACEMENT_STYLES}${CONTEXT_TOOLBAR_STYLES}${PLATFORM_AREA_STYLES}${CONNECTION_NEED_AREA_STYLES}${PACKAGE_INSTALL_AREA_STYLES}${COMPOSER_STYLES}${SUBTASK_CONVERSATION_STYLES}`;
}

/**
 * The way in: the opening, Welcome, the project chooser, the new-project journey and the update page are one frame (a
 * titlebar, a stage, the resident bar) and one sheet, so the browser keeps it across the pages of the way in.
 */
export function renderMolisWorkArrivalStylesheet(): string {
  return `${STYLES}${VISUAL_FOUNDATION_PAGE_STYLES}${IMMERSIVE_NAVIGATION_STYLES}${PAGE_CHROME_OVERLAY}${PAGE_PRIMITIVE_TAIL}${TYPEFACE_STYLES}${CRAFT_FINISH_STYLES}${ASSISTANT_INTERACTION_STYLES}${AUTHORIZATION_LAYOUT_STYLES}${NAVIGATION_FLOW_STYLES}${ARRIVAL_STYLES}${MATERIALS_RECOVERY_PARTS_STYLES}${AUTOMATION_STYLES}${COMPOSER_STYLES}${SUBTASK_CONVERSATION_STYLES}${TASK_FLOAT_STYLES}${GLYPH_TAB_STYLES}`;
}

/** Shared settings presentation, reused across project and global settings routes. */
export function renderMolisWorkSettingsStylesheet(): string {
  return `${STYLES}${MORE_STYLES}${RESPONSIVE_STYLES}${SETTINGS_STYLES}${SKILL_SETTINGS_STYLES}${LOCAL_DIRECTORY_SETTINGS_STYLES}${WEB_SEARCH_SETTINGS_STYLES}${MODEL_SETTINGS_STYLES}${MEMORY_SETTINGS_STYLES}${KNOWLEDGE_SETTINGS_STYLES}${KNOWLEDGE_PICKER_STYLES}${PLUGIN_TRUST_SETTINGS_STYLES}${ITEM_ROW_STYLES}${PROJECT_GUIDANCE_SETTINGS_STYLES}${VISUAL_FOUNDATION_PAGE_STYLES}${SETTINGS_IA_NAV_STYLES}${COSS_CONTROL_STYLES}${PROJECT_SETTINGS_PAGE_STYLES}${PROJECT_DIRECTORIES_STYLES}${INTERACTION_OPTION_STYLES}${SURFACE_LANGUAGE_STYLES}${LINEAR_DENSITY_STYLES}${KEEP_EDITS_TAIL}${TYPEFACE_STYLES}${PLUGIN_STAGE_STYLES}${FUNCTIONS_STYLES}${CAPABILITIES_STYLES}${CRAFT_FINISH_STYLES}${NAVIGATION_FLOW_STYLES}`;
}

const PLUGIN_FRAME_MICRO_STYLES = `${SHOW_MORE_STYLES}${MEDIA_ZOOM_STYLES}${FOLLOW_STYLES}${OVERFLOW_FADE_STYLES}${FIELD_FIT_STYLES}${COPY_FEEDBACK_STYLES}${NUMBER_STYLES}${STREAM_TEXT_STYLES}${HIDDEN_SCROLLBAR_STYLES}`;

/**
 * Dedicated lightweight (<80 KB minified) base stylesheet for opaque plugin `srcdoc` frames (102-1).
 * Uses CSS Cascade Layers (`@layer`) for reset, tokens, and foundation defaults while keeping stage,
 * shared primitives (including fields, severity, calendar, layout shell, and diff view), stage finish,
 * and platform control invariants unlayered so specificity resolves identically against unlayered plugin
 * stylesheets without breaking `:where()` resets, stage overrides, or focus contrast.
 */
export function renderMolisWorkPluginBaseStylesheet(): string {
  let sheet = `@layer reset, tokens, foundation;
@layer reset { *, *::before, *::after { box-sizing: border-box; } button, input, textarea, select { font: inherit; } button { color: inherit; } svg { width: 1em; height: 1em; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; } [hidden] { display: none !important; } .icon-sprite { position: absolute; width: 0; height: 0; overflow: hidden; } }
@layer tokens { ${PLUGIN_TYPEFACE_STYLES}${PLUGIN_MOTION_STYLES} }
@layer foundation { ${PLUGIN_FOUNDATION_STYLES} }
${PLUGIN_STAGE_LAYER_STYLES}${PLACEMENT_SLOT_STYLES}${PRIMITIVE_PLUGIN_STYLES}${PLUGIN_COSS_CONTROL_STYLES}${PLUGIN_FRAME_MICRO_STYLES}${DIFF_VIEW_STYLES}${CODE_TOKEN_STYLES}${PLUGIN_STAGE_FINISH_STYLES}
.appearance-notice.mw-toast { position: fixed; inset-inline: 0; margin-inline: auto; bottom: 22px; z-index: 31; max-width: min(38em, calc(100vw - 24px)); }
html[data-craft-still] { *, *::before, *::after { transition-duration: 0s !important; transition-delay: 0s !important; } :is(dialog[open], .mw-check, .mw-radio, [data-craft-new], [data-just-opened], [data-just-opened] > *, .is-arriving, .is-arriving *) { animation: none !important; } }
body .mw-toggle-group {
  display: inline-flex; gap: 3px; padding: 3px; border: 0; border-radius: 11px; background: var(--control-fill); box-shadow: inset 0 0 0 1px var(--line);
  > :is(button, a) {
    min-height: 26px; padding: 0 12px; border: 0; border-radius: 8px; background: transparent; color: var(--muted);
    font-size: 12px; font-weight: var(--weight-control); box-shadow: none;
    &:hover { color: var(--ink); background: transparent; }
  }
  > :is([aria-current="true"], [aria-current="page"], [aria-pressed="true"], .is-current, .is-active) {
    color: var(--ink); background: var(--paper); box-shadow: var(--lift-1), inset 0 1px 0 var(--edge-highlight);
  }
}
body.immersive-workbench .mw-select-picker__trigger:focus-visible { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 16%, transparent); }`;
  const rootVars = new Set<string>();
  for (const match of sheet.matchAll(/:root(?:\s*,\s*\[data-ui-[^\]]+\])*\s*\{([^}]*)\}/g)) {
    for (const entry of match[1].split(";")) {
      const split = entry.indexOf(":");
      if (split > 0) {
        const name = entry.slice(0, split).trim();
        if (name.startsWith("--")) rootVars.add(name);
      }
    }
  }
  sheet = sheet
    .replace(/  \.mw-toggle-group \{ display: inline-flex;[^\n]*\}\n?/, "")
    .replaceAll("width='16' height='16' viewBox='0 0 24 24'", "viewBox='0 0 24 24'")
    .replace(/ui-monospace,\s*SFMono-Regular,\s*Menlo,\s*monospace/g, "var(--font-mono)")
    .replace(/(--[\w-]+):([^;{}]+)/g, (_, name: string, value: string) => `${name}:${value.trim().replace(/,\s+/g, ",")}`)
    .replace(/var\((--[\w-]+),\s+/g, "var($1,")
    .replace(/color-mix\(in srgb,\s+/g, "color-mix(in srgb,")
    .replace(/,\s+transparent\)/g, ",transparent)")
    .replace(/,\s+var\(/g, ",var(")
    .replace(/#([0-9a-fA-F])\1([0-9a-fA-F])\2([0-9a-fA-F])\3\b/g, "#$1$2$3")
    .replace(/rgba\((\d+),\s*(\d+),\s*(\d+),\s*([.\d]+)\)/g, "rgb($1 $2 $3/$4)")
    .replace(/\boutline:\s*none\b/g, "outline:0")
    .replace(/\bborder:\s*none\b/g, "border:0")
    .replace(/\b(margin|padding):\s*(\S+)\s+(\S+)\s+\2\s+\3(?=\s*[;}])/g, "$1:$2 $3")
    .replace(/\b(margin|padding):\s*(\S+)\s+(\S+)\s+\2(?=\s*[;}])/g, "$1:$2 $3")
    .replace(/\b(margin|padding):\s*(\S+)\s+\2(?=\s*[;}])/g, "$1:$2")
    .replace(/\b(min|max|clamp|minmax|repeat|cubic-bezier)\(([^()]+)\)/g, (_, fn: string, args: string) => `${fn}(${args.replace(/,\s+/g, ",")})`)
    .replace(/\b([1-9])00ms\b/g, ".$1s")
    .replace(/\b([1-9])([1-9])0ms\b/g, ".$1$2s")
    .replace(/\b0\.(\d)/g, ".$1")
    .replace(/\s*-webkit-appearance:\s*none;/g, "");
  {
    let stripped = "";
    let index = 0;
    while (index < sheet.length) {
      if (sheet.startsWith("var(--", index)) {
        const comma = sheet.indexOf(",", index + 4);
        const close = sheet.indexOf(")", index + 4);
        if (comma !== -1 && (close === -1 || comma < close)) {
          const name = sheet.slice(index + 4, comma).trim();
          if (/^--[\w-]+$/.test(name) && rootVars.has(name)) {
            let depth = 1;
            let end = comma + 1;
            while (end < sheet.length && depth > 0) {
              if (sheet[end] === "(") depth += 1;
              else if (sheet[end] === ")") depth -= 1;
              end += 1;
            }
            if (depth === 0) {
              stripped += `var(${name})`;
              index = end;
              continue;
            }
          }
        }
      }
      stripped += sheet[index];
      index += 1;
    }
    sheet = stripped.replace(/\btransparent\b/g, "#0000");
  }
  const reducedMotionBodies: string[] = [];
  sheet = sheet.replace(/(^|\n|\})[ \t]*@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g, (whole, lead: string, body: string) => {
    const trimmed = body.trim();
    if (!trimmed || /^[&>]/.test(trimmed) || !trimmed.includes("{")) {
      return whole;
    }
    reducedMotionBodies.push(trimmed);
    return lead;
  });
  if (reducedMotionBodies.length > 0) {
    const grouped = new Map<string, string[]>();
    const other: string[] = [];
    for (const block of reducedMotionBodies) {
      for (const rule of block.matchAll(/([^{};]+)\{([^{}]+)\}/g)) {
        const sel = rule[1]!.trim();
        const rawDecl = rule[2]!.trim().replace(/;$/, "");
        const decl = rawDecl.replace(/\s*:\s*/g, ":").replace(/\s*;\s*/g, ";");
        if (decl === "animation:none" || decl === "transition:none" || decl === "animation:none;transition:none") {
          const list = grouped.get(decl) ?? [];
          list.push(sel);
          grouped.set(decl, list);
        } else {
          other.push(`${sel}{${rawDecl}}`);
        }
      }
    }
    const merged = [...other, ...[...grouped.entries()].map(([decl, sels]) => `${sels.join(",")}{${decl}}`)];
    sheet += `\n@media (prefers-reduced-motion: reduce) { ${merged.join(" ")} }`;
  }
  // Merge repeated top-level unlayered ellipsis utilities at the first occurrence (before later overrides).
  // Keep font-variant-numeric: tabular-nums in place so diff tabular-nums always stays after font: shorthands.
  for (const body of [
    "min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;",
  ]) {
    const escaped = body.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/:\s+/g, ":\\s*").replace(/;\s+/g, ";\\s*");
    const ruleRe = new RegExp(`(^|\\n)([ \\t]*)(?!@)([^{};@\\n]+?)\\s*\\{\\s*${escaped}\\s*\\}`, "g");
    const selectors: string[] = [];
    let matched = false;
    sheet = sheet.replace(ruleRe, (whole, lead: string, _indent: string, sel: string) => {
      const trimmed = sel.trim();
      if (trimmed.startsWith("&") || trimmed.startsWith(">") || trimmed.startsWith(":where(")) return whole;
      selectors.push(trimmed);
      if (!matched) { matched = true; return `${lead}__MERGED_UTILITY__`; }
      return lead;
    });
    if (matched) sheet = sheet.replace("__MERGED_UTILITY__", `${selectors.join(",")} { ${body} }`);
  }
  return sheet;
}

/** Shared workbench behavior. Locale strings and project facts remain page-local. */
export function workbenchClientSource(): string {
  return `${UI_REQUEST_CLIENT_SCRIPT}${CAPABILITY_ASSET_LOADER}${DROP_ZONE_CLIENT_SCRIPT}${COMPOSER_LOADER_CLIENT_SCRIPT}${COMPOSER_SWEEP_CLIENT_SCRIPT}${SETTINGS_REREAD_CLIENT_SCRIPT}${SETTINGS_PLUGIN_FRAME_CLIENT_SCRIPT}${SETTINGS_PLUGIN_ENABLE_CLIENT_SCRIPT}${MODEL_SETTINGS_CLIENT_SCRIPT}${PROMPT_SETTINGS_CLIENT_SCRIPT}${ASSISTANT_SETTINGS_CLIENT_SCRIPT}${LOCAL_DIRECTORY_SETTINGS_CLIENT_SCRIPT}${WEB_SEARCH_SETTINGS_CLIENT_SCRIPT}${MEMORY_SETTINGS_CLIENT_SCRIPT}${WORK_RECORDS_SETTINGS_LOADER_SCRIPT}${SKILL_SETTINGS_CLIENT_SCRIPT}${KIT_SETTINGS_LOADER_SCRIPT}${CHARACTERS_SETTINGS_LOADER_SCRIPT}${PLUGIN_TRUST_SETTINGS_CLIENT_SCRIPT}${AGENT_DIAGNOSTICS_CLIENT_SCRIPT}${SETTINGS_UPDATE_CLIENT_SCRIPT}${CLIENT_SCRIPT}${WRITE_CHECKERS_CLIENT_SCRIPT}${PROJECT_DIRECTORIES_CLIENT_SCRIPT}${PROJECT_SETTINGS_CLIENT_SCRIPT}${PROJECT_GUIDANCE_CLIENT_SCRIPT}${RUNTIME_PLAN_CLIENT_SCRIPT}${WEB_SERVICE_SETTINGS_SCRIPT}${SETTINGS_VIEW_HEIGHT_CLIENT_SCRIPT}${VISUAL_FOUNDATION_CLIENT_SCRIPT}${SIDE_BROWSER_SCRIPT}${SIDE_COMPUTER_SCRIPT}${SIDE_HELP_SCRIPT}${SIDE_LINKS_SCRIPT}${SYNC_INDICATOR_SCRIPT}${AUTOMATION_RECOMMENDATIONS_LOADER}${appearanceClientSource()}`;
}
let compiledClient:string|undefined;
export function renderMolisWorkWorkbenchClientScript():string {
  return compiledClient??=readFileSync(new URL('./workbench-client.js',import.meta.url),'utf8');
}
let compiledMainline:string|undefined;
export function renderMolisWorkMainlineClientScript():string {
  return compiledMainline??=readFileSync(new URL('./mainline-client.js',import.meta.url),'utf8');
}
