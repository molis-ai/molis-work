import { ASSISTANT_READING_STYLES } from "./styles/assistant-reading.js";
import { ASSISTANT_WORKSPACE_STYLES, ASSISTANT_BOARD_STYLES } from "./styles/assistant-workspace.js";
import { KIT_SETTINGS_LOADER_SCRIPT, MEMORY_SETTINGS_CLIENT_SCRIPT, WORK_RECORDS_SETTINGS_LOADER_SCRIPT, EVALUATION_SETTINGS_LOADER_SCRIPT } from "./settings-capability-tabs.js";
import { CHARACTERS_SETTINGS_LOADER_SCRIPT, renderMolisWorkCharactersClientScript } from "./characters/ui.js";
import { PLATFORM_SURFACE_CLIENT_PATHS, type PlatformSurfaceClientPath } from "@molis-ai/molis-work-ui-host";
import { SKILL_SETTINGS_STYLES, MEMORY_SETTINGS_STYLES, KNOWLEDGE_PICKER_STYLES, KNOWLEDGE_SETTINGS_STYLES, PLUGIN_TRUST_SETTINGS_STYLES, PROJECT_SETTINGS_PAGE_STYLES, PROJECT_DIRECTORIES_STYLES } from "./styles/project-settings-page.js";
import { PLATFORM_AREA_STYLES, CONNECTION_NEED_AREA_STYLES, LETTER_AREA_STYLES, SEND_AREA_STYLES, PLACEMENT_SLOT_STYLES, PLACEMENT_STYLES, PROJECT_HOME_STYLES } from "./styles/platform-area.js";
import { readFileSync } from "node:fs";
import { appearanceClientSource } from "./settings-appearance.js";
import { FUNCTIONS_STYLES } from "./judgment-rules/styles.js";
import { MATERIALS_STAGE_STYLES, SIDE_BROWSER_SCRIPT, SIDE_BROWSER_STYLES, SIDE_COMPUTER_SCRIPT, SIDE_COMPUTER_STYLES, SIDE_FILES_STYLES, SIDE_HELP_SCRIPT, SIDE_PANEL_STYLES } from "./side-panel.js";
import { AGENT_NETWORK_STYLES } from "./agent-network-styles.js";
import { AGENT_REVIEW_STYLES } from "./agent-review-surface.js";
import { MODEL_SETTINGS_STYLES, CONNECTOR_EXPERIENCE_STYLES, CAPABILITIES_STYLES } from "./styles/settings-models.js";
import { CONNECTION_PAGE_STYLES } from "./styles/connection-page.js";
import { CHECKS_STYLES } from "./styles/checks.js";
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
  TIP_STYLES,
  MEDIA_ZOOM_STYLES,
  PLUGIN_MOTION_STYLES,
  NUMBER_STYLES,
  OVERFLOW_FADE_STYLES,
  SHOW_MORE_STYLES,
  STREAM_TEXT_STYLES,
  INTERACTION_DATE_STYLES,
  DROP_ZONE_CLIENT_SCRIPT, COMPOSER_LOADER_CLIENT_SCRIPT, COMPOSER_SWEEP_CLIENT_SCRIPT, COMPOSER_STYLES, SUBTASK_CONVERSATION_STYLES, TASK_BOARD_STYLES,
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
  WORKSPACE_FRAME_STYLES,
  CAPSULE_COMPOSER_STYLES,
  RESTING_STATE_STYLES,
  APPEARANCE_PARTS_STYLES,
  MATERIALS_RECOVERY_PARTS_STYLES,
  RECOVERY_PARTS_STYLES,
  CODE_TOKEN_STYLES,
  HOME_PAGE_ADOPTION_STYLES,
  PLUGIN_TYPEFACE_STYLES,
  TYPEFACE_STYLES,
  VISUAL_FOUNDATION_CLIENT_SCRIPT,
  VISUAL_FOUNDATION_PAGE_STYLES,
  FIELD_FOCUS,
  FIELD_FOCUS_FORCED_COLORS,
} from "@molis-ai/molis-work-design-system";
import { ARTIFACT_EMBED_STYLES, ARTIFACT_WORKBENCH_STYLES } from "./artifacts/index.js";
import {
  AUTOMATION_RECOMMENDATIONS_LOADER,
  CAPABILITY_ASSET_LOADER,
  CLIENT_SCRIPT,
  CONTROL_CLIENT_SCRIPT as UI_REQUEST_CLIENT_SCRIPT,
  MODEL_SETTINGS_CLIENT_SCRIPT,
  MORE_STYLES,
  PROJECT_DIRECTORIES_CLIENT_SCRIPT,
  PROJECT_GUIDANCE_SETTINGS_STYLES,
  PROJECT_SETTINGS_CLIENT_SCRIPT,
  RESPONSIVE_STYLES,
  RUNTIME_PLAN_CLIENT_SCRIPT,
  SETTINGS_IA_NAV_STYLES,
  SETTINGS_PLUGIN_FRAME_CLIENT_SCRIPT,
  SETTINGS_REREAD_CLIENT_SCRIPT,
  SETTINGS_STYLES,
  SETTINGS_UPDATE_CLIENT_SCRIPT,
  SETTINGS_VIEW_HEIGHT_CLIENT_SCRIPT,
  STYLES,
  WEB_SERVICE_SETTINGS_SCRIPT,
} from "./browser-assets.js";
import { DETAIL_READING_STYLES, FOCUS_SECTION_STYLES, PLUGIN_STAGE_FINISH_STYLES, PLUGIN_STAGE_LAYER_STYLES, PLUGIN_STAGE_STYLES, SURFACE_LANGUAGE_STYLES } from "./styles/plugin-stage.js";
import { APPEARANCE_NOTICE_STYLES } from "./styles/settings.js";
import { IMMERSIVE_DIRECTORY_STYLES, IMMERSIVE_NAVIGATION_STYLES, LINEAR_DENSITY_STYLES, PLUGIN_MARKET_STYLES } from "./styles/immersive-navigation.js";
import { ARRIVAL_STYLES } from "./styles/arrival.js";
import { GLOBAL_SEARCH_CONTENT_STYLES, NAVIGATION_FLOW_STYLES, WORKBENCH_NAVIGATION_STYLES, WORKBENCH_FRAME_PAGE_STYLES } from "./styles/workbench-frame.js";
import { TAB_WORKSPACE_STYLES, TAB_GROUP_STYLES, GLYPH_TAB_STYLES } from "./styles/tab-workspace.js";
import { TASK_FLOAT_STYLES, WORK_LINE_STYLES, MAINLINE_WORKBENCH_STYLES } from "./styles/work-line.js";
import { AUTHORIZATION_LAYOUT_STYLES, AUTOMATION_STYLES } from "./assistant-dock.js";
import { AUTHORIZATION_SETTINGS_STYLES } from "./settings-authorizations.js";
import { MEMORY_SURFACE_STYLES, renderMolisWorkMemoryClientScript, SIDE_MEMORY_SCRIPT } from "./memory/ui.js";
import { renderMolisWorkSessionsClientScript, SESSIONS_SURFACE_STYLES } from "./sessions/ui.js";

/** Coss/texture/primitive/typeface overlay. Appended after page CSS so mw-* wins; source comments stay in source. */
const PAGE_CHROME_OVERLAY = `${COSS_CONTROL_STYLES}${SURFACE_LANGUAGE_STYLES}`;
const PAGE_PRIMITIVE_TAIL = `${INTERACTION_TEXTURE_STYLES}${PRIMITIVE_STYLES}${MICRO_INTERACTION_STYLES}${APPEARANCE_NOTICE_STYLES}`;
/** The pages that hold the rule editor (settings) and Feed's rule page (Workbench) also take the keep-edits parts. */
const KEEP_EDITS_TAIL = `${PAGE_PRIMITIVE_TAIL}${KEEP_EDITS_STYLES}${SOURCE_LADDER_STYLES}${APPEARANCE_PARTS_STYLES}${AUTHORIZATION_LAYOUT_STYLES}${AUTHORIZATION_SETTINGS_STYLES}${AUTOMATION_STYLES}`;
/** The Assistant's questions, action cards and next steps, where the Assistant is (the workbench and the project chooser). */
const ASSISTANT_INTERACTION_STYLES = `${INPUT_RECEIPTS_STYLES}${INTERACTION_QUESTION_STYLES}${INTERACTION_DATE_STYLES}${INTERACTION_NUMBER_STYLES}${INTERACTION_REFERENCE_STYLES}${INTERACTION_OPERATION_STYLES}${INTERACTION_STEP_STYLES}`;

/** Shared workbench presentation. Kept outside project HTML so the browser can reuse it. Settings opened inside a project draw
 *  here, so the settings pages' own sheets (the connectors' among them) are here as well as in the settings sheet. */
export function renderMolisWorkWorkbenchStylesheet(): string {
  return `${STYLES}${MORE_STYLES}${RESPONSIVE_STYLES}${VISUAL_FOUNDATION_PAGE_STYLES}${FOCUS_SECTION_STYLES}${ARTIFACT_EMBED_STYLES}${ARTIFACT_WORKBENCH_STYLES}${IMMERSIVE_NAVIGATION_STYLES}${PLUGIN_MARKET_STYLES}${IMMERSIVE_DIRECTORY_STYLES}${PROJECT_HOME_STYLES}${PLUGIN_STAGE_STYLES}${TAB_WORKSPACE_STYLES}${DETAIL_READING_STYLES}${PROJECT_GUIDANCE_SETTINGS_STYLES}${SETTINGS_STYLES}${SKILL_SETTINGS_STYLES}${CONNECTION_PAGE_STYLES}${MODEL_SETTINGS_STYLES}${MEMORY_SETTINGS_STYLES}${KNOWLEDGE_SETTINGS_STYLES}${PLUGIN_TRUST_SETTINGS_STYLES}${KNOWLEDGE_PICKER_STYLES}${PROJECT_SETTINGS_PAGE_STYLES}${PROJECT_DIRECTORIES_STYLES}${CONNECTOR_EXPERIENCE_STYLES}${CAPABILITIES_STYLES}${FUNCTIONS_STYLES}${PAGE_CHROME_OVERLAY}${LINEAR_DENSITY_STYLES}${KEEP_EDITS_TAIL}${RECOVERY_PARTS_STYLES}${CODE_TOKEN_STYLES}${HOME_PAGE_ADOPTION_STYLES}${DIFF_VIEW_STYLES}${AGENT_REVIEW_STYLES}${AGENT_NETWORK_STYLES}${TYPEFACE_STYLES}${CRAFT_FINISH_STYLES}${ASSISTANT_INTERACTION_STYLES}${NAVIGATION_FLOW_STYLES}${TAB_GROUP_STYLES}${WORKBENCH_NAVIGATION_STYLES}${WORK_LINE_STYLES}${WORKSPACE_FRAME_STYLES}${WORKBENCH_FRAME_PAGE_STYLES}${MAINLINE_WORKBENCH_STYLES}${GLYPH_TAB_STYLES}${SIDE_PANEL_STYLES}${SIDE_BROWSER_STYLES}${SIDE_COMPUTER_STYLES}${SIDE_FILES_STYLES}${MATERIALS_STAGE_STYLES}${WHO_STYLES}${SESSION_SOURCE_STYLES}${SESSIONS_SURFACE_STYLES}${MEMORY_SURFACE_STYLES}${GLOBAL_SEARCH_CONTENT_STYLES}${PLACEMENT_STYLES}${CONTEXT_TOOLBAR_STYLES}${PLATFORM_AREA_STYLES}${CONNECTION_NEED_AREA_STYLES}${LETTER_AREA_STYLES}${SEND_AREA_STYLES}${CHECKS_STYLES}${COMPOSER_STYLES}${CAPSULE_COMPOSER_STYLES}${SUBTASK_CONVERSATION_STYLES}${TASK_BOARD_STYLES}${ASSISTANT_BOARD_STYLES}${RESTING_STATE_STYLES}${ASSISTANT_READING_STYLES}${ASSISTANT_WORKSPACE_STYLES}`;
}

/**
 * The way in: the opening, Welcome, the project chooser, the new-project journey and the update page are one frame (a
 * titlebar, a stage, the resident bar) and one sheet, so the browser keeps it across the pages of the way in.
 */
export function renderMolisWorkArrivalStylesheet(): string {
  return `${STYLES}${VISUAL_FOUNDATION_PAGE_STYLES}${IMMERSIVE_NAVIGATION_STYLES}${PAGE_CHROME_OVERLAY}${PAGE_PRIMITIVE_TAIL}${TYPEFACE_STYLES}${CRAFT_FINISH_STYLES}${ASSISTANT_INTERACTION_STYLES}${AUTHORIZATION_LAYOUT_STYLES}${NAVIGATION_FLOW_STYLES}${GLOBAL_SEARCH_CONTENT_STYLES}${ARRIVAL_STYLES}${MATERIALS_RECOVERY_PARTS_STYLES}${AUTOMATION_STYLES}${COMPOSER_STYLES}${CAPSULE_COMPOSER_STYLES}${WORKSPACE_FRAME_STYLES}${SUBTASK_CONVERSATION_STYLES}${TASK_BOARD_STYLES}${ASSISTANT_BOARD_STYLES}${ASSISTANT_READING_STYLES}${ASSISTANT_WORKSPACE_STYLES}${TASK_FLOAT_STYLES}${GLYPH_TAB_STYLES}${MEMORY_SURFACE_STYLES}`;
}

/** Shared settings presentation, reused across project and global settings routes. */
export function renderMolisWorkSettingsStylesheet(): string {
  return `${STYLES}${MORE_STYLES}${RESPONSIVE_STYLES}${SETTINGS_STYLES}${SKILL_SETTINGS_STYLES}${CONNECTION_PAGE_STYLES}${MODEL_SETTINGS_STYLES}${MEMORY_SETTINGS_STYLES}${KNOWLEDGE_SETTINGS_STYLES}${KNOWLEDGE_PICKER_STYLES}${PLUGIN_TRUST_SETTINGS_STYLES}${ITEM_ROW_STYLES}${PROJECT_GUIDANCE_SETTINGS_STYLES}${VISUAL_FOUNDATION_PAGE_STYLES}${SETTINGS_IA_NAV_STYLES}${COSS_CONTROL_STYLES}${PROJECT_SETTINGS_PAGE_STYLES}${PROJECT_DIRECTORIES_STYLES}${INTERACTION_OPTION_STYLES}${SURFACE_LANGUAGE_STYLES}${LINEAR_DENSITY_STYLES}${KEEP_EDITS_TAIL}${TYPEFACE_STYLES}${PLUGIN_STAGE_STYLES}${FUNCTIONS_STYLES}${CAPABILITIES_STYLES}${CRAFT_FINISH_STYLES}${NAVIGATION_FLOW_STYLES}`;
}

const PLUGIN_FRAME_MICRO_STYLES = `${SHOW_MORE_STYLES}${MEDIA_ZOOM_STYLES}${FOLLOW_STYLES}${OVERFLOW_FADE_STYLES}${FIELD_FIT_STYLES}${COPY_FEEDBACK_STYLES}${NUMBER_STYLES}${STREAM_TEXT_STYLES}${TIP_STYLES}${HIDDEN_SCROLLBAR_STYLES}`;

/**
 * Dedicated lightweight (<84 KB minified) base stylesheet for opaque plugin `srcdoc` frames (102-1).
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
${PLUGIN_STAGE_LAYER_STYLES}${PLACEMENT_SLOT_STYLES}${PRIMITIVE_PLUGIN_STYLES}${PLUGIN_COSS_CONTROL_STYLES}${PLUGIN_FRAME_MICRO_STYLES}${DIFF_VIEW_STYLES}${CODE_TOKEN_STYLES}${PLUGIN_STAGE_FINISH_STYLES}${RESTING_STATE_STYLES}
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
body.immersive-workbench .mw-select-picker__trigger:focus-visible { ${FIELD_FOCUS}; }
body.immersive-workbench .mw-select-picker__trigger[aria-invalid="true"]:focus-visible { outline: 2px solid var(--red); outline-offset: 1px; border-color: var(--red); box-shadow: none; }
@media (forced-colors: active) { body.immersive-workbench .mw-select-picker__trigger:not(.mw-input-group *, .mw-number *):focus-visible { ${FIELD_FOCUS_FORCED_COLORS}; } }`;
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
  // Frame timing tokens live on :root. Share the two repeated duration/curve
  // pairs without freezing either token to the value of a specific skin.
  sheet = sheet
    .replaceAll("var(--dur-move) var(--ease-quint)", "var(--mw-move)")
    .replaceAll("var(--dur-hover) var(--ease-quint)", "var(--mw-hover)");
  sheet += "\n:root{--mw-move:var(--dur-move) var(--ease-quint);--mw-hover:var(--dur-hover) var(--ease-quint)}";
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
const SIDE_LINKS_SCRIPT = readFileSync(new URL("./side-links.js", import.meta.url), "utf8").trim();
export const SYNC_INDICATOR_SCRIPT = readFileSync(new URL("../dist/sync-indicator-client.js", import.meta.url), "utf8").trim();

export function workbenchClientSource(): string {
  // Keep the public factory at script scope. The page programs run in their original
  // order and share private literals without adding any page globals. Local
  // bindings let the minifier give frequently used browser globals short names.
  // Shared controls keep their own global bindings even when installed in the middle of the page.
  return `${UI_REQUEST_CLIENT_SCRIPT};
((document,window,globalThis,Math,Object,JSON,Array,String,Number,Boolean,Promise,Map,Set,encodeURIComponent,Error,Intl,WeakMap,WeakSet,installFoundation)=>{${CAPABILITY_ASSET_LOADER}${DROP_ZONE_CLIENT_SCRIPT}${COMPOSER_LOADER_CLIENT_SCRIPT}${COMPOSER_SWEEP_CLIENT_SCRIPT}${SETTINGS_REREAD_CLIENT_SCRIPT}${SETTINGS_PLUGIN_FRAME_CLIENT_SCRIPT}${MODEL_SETTINGS_CLIENT_SCRIPT}${MEMORY_SETTINGS_CLIENT_SCRIPT}${WORK_RECORDS_SETTINGS_LOADER_SCRIPT}${EVALUATION_SETTINGS_LOADER_SCRIPT}${KIT_SETTINGS_LOADER_SCRIPT}${CHARACTERS_SETTINGS_LOADER_SCRIPT}${SETTINGS_UPDATE_CLIENT_SCRIPT}${CLIENT_SCRIPT}${PROJECT_DIRECTORIES_CLIENT_SCRIPT}${PROJECT_SETTINGS_CLIENT_SCRIPT}${RUNTIME_PLAN_CLIENT_SCRIPT}${WEB_SERVICE_SETTINGS_SCRIPT}${SETTINGS_VIEW_HEIGHT_CLIENT_SCRIPT};installFoundation();${SIDE_BROWSER_SCRIPT}${SIDE_COMPUTER_SCRIPT}${SIDE_HELP_SCRIPT}${SIDE_MEMORY_SCRIPT}${SIDE_LINKS_SCRIPT}${SYNC_INDICATOR_SCRIPT}${AUTOMATION_RECOMMENDATIONS_LOADER}${appearanceClientSource()}
})(document,window,globalThis,Math,Object,JSON,Array,String,Number,Boolean,Promise,Map,Set,encodeURIComponent,Error,Intl,WeakMap,WeakSet,()=>{${VISUAL_FOUNDATION_CLIENT_SCRIPT}});`;
}
let compiledClient: string | undefined;
export function renderMolisWorkWorkbenchClientScript(): string {
  return compiledClient ??= readFileSync(new URL("./workbench-client.js", import.meta.url), "utf8");
}
let compiledMainline: string | undefined;
export function renderMolisWorkMainlineClientScript(): string {
  return compiledMainline ??= readFileSync(new URL("./mainline-client.js", import.meta.url), "utf8");
}
let compiledRichText: string | undefined;
export function renderMolisWorkRichTextClientScript(): string {
  return compiledRichText ??= readFileSync(new URL("./rich-text-client.js", import.meta.url), "utf8");
}
let compiledAssistantSubtasks: string | undefined;
export function renderMolisWorkAssistantSubtasksClientScript(): string {
  return compiledAssistantSubtasks ??= readFileSync(new URL("./assistant-subtasks-bundle.js", import.meta.url), "utf8");
}
let compiledPublishing: string | undefined;
export function renderMolisWorkPublishingClientScript(): string {
  return compiledPublishing ??= readFileSync(new URL("../dist/publishing.js", import.meta.url), "utf8");
}

let compiledSetupSave: string | undefined;
/** 「把这套摆法存下来」, fetched the first time a project is saved as a setup (118-4). */
export function renderMolisWorkSetupSaveClientScript(): string {
  return compiledSetupSave ??= readFileSync(new URL("../dist/setup-save.js", import.meta.url), "utf8");
}

let compiledMake: string | undefined;
/** 「建」, the panel that shows what will be made from the words in hand (119-2). */
export function renderMolisWorkMakeClientScript(): string {
  return compiledMake ??= readFileSync(new URL("../dist/make.js", import.meta.url), "utf8");
}

let compiledCarry: string | undefined;
/** What follows a drag across the workbench, fetched by the first one (119-4). */
export function renderMolisWorkCarryClientScript(): string {
  return compiledCarry ??= readFileSync(new URL("../dist/carry.js", import.meta.url), "utf8");
}

let compiledNote: string | undefined;
/** Writing a conclusion in the project's discussion, fetched by the first one (132-5). */
export function renderMolisWorkNoteClientScript(): string {
  return compiledNote ??= readFileSync(new URL("../dist/note.js", import.meta.url), "utf8");
}

/** Bind only the programs here. Their URLs and when to load them belong to the surface. */
const platformSurfacePrograms: Readonly<Record<PlatformSurfaceClientPath, () => string>> = {
  [PLATFORM_SURFACE_CLIENT_PATHS.characters]: renderMolisWorkCharactersClientScript,
  [PLATFORM_SURFACE_CLIENT_PATHS.sessions]: renderMolisWorkSessionsClientScript,
  [PLATFORM_SURFACE_CLIENT_PATHS.memory]: renderMolisWorkMemoryClientScript,
};

export function platformSurfaceClientScript(path: PlatformSurfaceClientPath): string {
  return platformSurfacePrograms[path]();
}
