import type { UiHelpDeclaration } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PlatformSettingsHelpId } from "./platform-settings-registry.js";
import { renderHelpButton, renderHelpDeclarationScript, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";

type HelpField = "title" | "what" | "how" | "scope";
const SETTINGS_HELP = {
  appearance: {
    title: "workbench.settings-help.appearance.title", what: "workbench.settings-help.appearance.what",
    how: "workbench.settings-help.appearance.how", scope: "workbench.settings-help.appearance.scope",
  },
  models: {
    title: "workbench.settings-help.models.title", what: "workbench.settings-help.models.what",
    how: "workbench.settings-help.models.how", scope: "workbench.settings-help.models.scope",
  },
  runtimes: {
    title: "workbench.settings-help.runtimes.title", what: "workbench.settings-help.runtimes.what",
    how: "workbench.settings-help.runtimes.how", scope: "workbench.settings-help.runtimes.scope",
  },
  assistant: {
    title: "workbench.settings-help.assistant.title", what: "workbench.settings-help.assistant.what",
    how: "workbench.settings-help.assistant.how", scope: "workbench.settings-help.assistant.scope",
  },
  authorizations: {
    title: "workbench.settings-help.authorizations.title", what: "workbench.settings-help.authorizations.what",
    how: "workbench.settings-help.authorizations.how", scope: "workbench.settings-help.authorizations.scope",
  },
  scenes: {
    title: "workbench.kit.scenes", what: "workbench.kit.scenes-note",
    how: "workbench.settings-help.scenes.how", scope: "workbench.settings-help.scenes.scope",
  },
  kit: {
    title: "workbench.settings-help.kit.title", what: "workbench.settings-help.kit.what",
    how: "workbench.settings-help.kit.how", scope: "workbench.settings-help.kit.scope",
  },
  prompts: {
    title: "workbench.settings-help.prompts.title", what: "workbench.settings-help.prompts.what",
    how: "workbench.settings-help.prompts.how", scope: "workbench.settings-help.prompts.scope",
  },
  memory: {
    title: "workbench.settings-help.memory.title", what: "workbench.settings-help.memory.what",
    how: "workbench.settings-help.memory.how", scope: "workbench.settings-help.memory.scope",
  },
  subscription: {
    title: "workbench.subscription.title", what: "workbench.subscription.what",
    how: "workbench.subscription.how", scope: "workbench.subscription.scope",
  },
  usage: {
    title: "workbench.settings-usage.title", what: "workbench.settings-usage.help-what",
    how: "workbench.settings-usage.help-how", scope: "workbench.settings-usage.help-scope",
  },
  evaluation: {
    title: "workbench.settings-help.evaluation.title", what: "workbench.settings-help.evaluation.what",
    how: "workbench.settings-help.evaluation.how", scope: "workbench.settings-help.evaluation.scope",
  },
  "work-records": {
    title: "workbench.settings-help.work-records.title", what: "workbench.settings-help.work-records.what",
    how: "workbench.settings-help.work-records.how", scope: "workbench.settings-help.work-records.scope",
  },
  connectors: {
    title: "workbench.settings-help.connectors.title", what: "workbench.settings-help.connectors.what",
    how: "workbench.settings-help.connectors.how", scope: "workbench.settings-help.connectors.scope",
  },
  projects: {
    title: "workbench.settings-help.projects.title", what: "workbench.settings-help.projects.what",
    how: "workbench.settings-help.projects.how", scope: "workbench.settings-help.projects.scope",
  },
  diagnostics: {
    title: "workbench.settings-help.diagnostics.title", what: "workbench.settings-help.diagnostics.what",
    how: "workbench.settings-help.diagnostics.how", scope: "workbench.settings-help.diagnostics.scope",
  },
  update: {
    title: "workbench.settings-help.update.title", what: "workbench.settings-help.update.what",
    how: "workbench.settings-help.update.how", scope: "workbench.settings-help.update.scope",
  },
  sync: {
    title: "workbench.settings-help.sync.title", what: "workbench.settings-help.sync.what",
    how: "workbench.settings-help.sync.how", scope: "workbench.settings-help.sync.scope",
  },
  storage: {
    title: "workbench.settings-help.storage.title", what: "workbench.settings-help.storage.what",
    how: "workbench.settings-help.storage.how", scope: "workbench.settings-help.storage.scope",
  },
  deleted: {
    title: "workbench.recent-deletions.title", what: "workbench.settings-help.deleted.what",
    how: "workbench.settings-help.deleted.how", scope: "workbench.settings-help.deleted.scope",
  },
  notifications: {
    title: "workbench.settings-help.notifications.title", what: "workbench.settings-help.notifications.what",
    how: "workbench.settings-help.notifications.how", scope: "workbench.settings-help.notifications.scope",
  },
  names: {
    title: "workbench.settings-help.names.title", what: "workbench.settings-help.names.what",
    how: "workbench.settings-help.names.how", scope: "workbench.settings-help.names.scope",
  },
  proactive: {
    title: "workbench.settings-help.proactive.title", what: "workbench.settings-help.proactive.what",
    how: "workbench.settings-help.proactive.how", scope: "workbench.settings-help.proactive.scope",
  },
  capabilities: {
    title: "workbench.settings-help.capabilities.title", what: "workbench.settings-help.capabilities.what",
    how: "workbench.settings-help.capabilities.how", scope: "workbench.settings-help.capabilities.scope",
  },
  general: {
    title: "workbench.settings-help.general.title", what: "workbench.settings-help.general.what",
    how: "workbench.settings-help.general.how", scope: "workbench.settings-help.general.scope",
  },
  workspaces: {
    title: "workbench.settings-help.workspaces.title", what: "workbench.settings-help.workspaces.what",
    how: "workbench.settings-help.workspaces.how", scope: "workbench.settings-help.workspaces.scope",
  },
  guidance: {
    title: "workbench.settings-help.guidance.title", what: "workbench.settings-help.guidance.what",
    how: "workbench.settings-help.guidance.how", scope: "workbench.settings-help.guidance.scope",
  },
  knowledge: {
    title: "workbench.settings-help.knowledge.title", what: "workbench.settings-help.knowledge.what",
    how: "workbench.settings-help.knowledge.how", scope: "workbench.settings-help.knowledge.scope",
  },
  characters: {
    title: "workbench.settings-help.characters.title", what: "workbench.settings-help.characters.what",
    how: "workbench.settings-help.characters.how", scope: "workbench.settings-help.characters.scope",
  },
  plugins: {
    title: "workbench.settings-help.plugins.title", what: "workbench.settings-help.plugins.what",
    how: "workbench.settings-help.plugins.how", scope: "workbench.settings-help.plugins.scope",
  },
  rules: {
    title: "workbench.settings-help.rules.title", what: "workbench.settings-help.rules.what",
    how: "workbench.settings-help.rules.how", scope: "workbench.settings-help.rules.scope",
  },
  "judgment-rules": {
    title: "workbench.settings-help.judgment-rules.title", what: "workbench.settings-help.judgment-rules.what",
    how: "workbench.settings-help.judgment-rules.how", scope: "workbench.settings-help.judgment-rules.scope",
  },
  "call-history": {
    title: "workbench.settings-help.call-history.title", what: "workbench.settings-help.call-history.what",
    how: "workbench.settings-help.call-history.how", scope: "workbench.settings-help.call-history.scope",
  },
} as const satisfies Record<PlatformSettingsHelpId, Record<HelpField, string>>;

const SURFACE_HELP = {
  home: {
    title: "workbench.surface-help.home.title", what: "workbench.surface-help.home.what",
    how: "workbench.surface-help.home.how", scope: "workbench.surface-help.home.scope",
  },
  artifacts: {
    title: "workbench.surface-help.artifacts.title", what: "workbench.surface-help.artifacts.what",
    how: "workbench.surface-help.artifacts.how", scope: "workbench.surface-help.artifacts.scope",
  },
  sessions: {
    title: "workbench.surface-help.sessions.title", what: "workbench.surface-help.sessions.what",
    how: "workbench.surface-help.sessions.how", scope: "workbench.surface-help.sessions.scope",
  },
} as const;

type HelpKey = (typeof SETTINGS_HELP)[PlatformSettingsHelpId][HelpField] | (typeof SURFACE_HELP)[keyof typeof SURFACE_HELP][HelpField];
type HelpKeys = Readonly<Record<HelpField, HelpKey>>;

function helpDeclaration(topicId: string, keys: HelpKeys): UiHelpDeclaration {
  return {
    default_topic: topicId,
    topics: [{
      id: topicId,
      title: { key: keys.title },
      sections: [
        { id: "what", heading: { key: "workbench.settings-help.heading-what" }, body: { key: keys.what } },
        { id: "how", heading: { key: "workbench.settings-help.heading-how" }, body: { key: keys.how } },
        { id: "scope", heading: { key: "workbench.settings-help.heading-scope" }, body: { key: keys.scope } },
      ],
    }],
  };
}

/** Global and project settings may share a help topic. */
export function settingsHelpDeclaration(sectionId: string): UiHelpDeclaration | null {
  if (!Object.hasOwn(SETTINGS_HELP, sectionId)) return null;
  return helpDeclaration(`settings-${sectionId}`, SETTINGS_HELP[sectionId as keyof typeof SETTINGS_HELP]);
}

export function workbenchSurfaceHelpDeclaration(surface: keyof typeof SURFACE_HELP): UiHelpDeclaration {
  if (surface === "home") return {
    default_topic: "workbench-home",
    topics: [{ id: "workbench-home", title: { key: SURFACE_HELP.home.title }, sections: [
      { id: "what", heading: { key: "workbench.settings-help.heading-what" }, body: { key: SURFACE_HELP.home.what } },
      { id: "how", heading: { key: "workbench.surface-help.home.todo" }, body: { key: SURFACE_HELP.home.how } },
      { id: "adjust", heading: { key: "workbench.surface-help.home.adjust" }, body: { key: "workbench.surface-help.home.arrange" } },
      { id: "undo", heading: { key: "workbench.surface-help.home.undo" }, body: { key: "workbench.surface-help.home.restore" } },
      { id: "scope", heading: { key: "workbench.surface-help.home.access" }, body: { key: SURFACE_HELP.home.scope } },
    ] }],
  };
  return helpDeclaration(`workbench-${surface}`, SURFACE_HELP[surface]);
}

/**
 * Attaches the uniform Scheme A 「帮助」 trigger and live-translatable declaration script to a settings
 * document (both standalone and embedded inside the workbench), so in-place language switches update the
 * help card without reloading (VUX-55, VUX-58).
 */
export function withSettingsHelp(sectionId: string, html: string): string {
  if (!html) return html;
  const declaration = settingsHelpDeclaration(sectionId);
  if (!declaration) return html;
  const button = renderHelpButton({
    topic: declaration.default_topic,
    label: uiText.text("common.help.title"),
    className: "mw-settings-help-btn",
  });
  let decorated = html;
  if (!html.includes("data-mw-help-trigger")) {
    if (/<div class="settings-heading-title">/u.test(html)) {
      decorated = html.replace(/(<div class="settings-heading-title">[\s\S]*?)(<\/div>)/u, `$1${button}$2`);
    } else if (/<header class="(?:settings-heading|settings-page-heading|guidance-page-header)[^"]*"[^>]*>[\s\S]*?<h1\b[^>]*>[\s\S]*?<\/h1>/u.test(html)) {
      decorated = html.replace(/(<header class="(?:settings-heading|settings-page-heading|guidance-page-header)[^"]*"[^>]*>)([\s\S]*?)(<h1\b[^>]*>[\s\S]*?<\/h1>)/u, `$1$2<div class="settings-heading-title">$3${button}</div>`);
    } else if (/<header\b[^>]*>[\s\S]*?<\/header>/u.test(html)) {
      decorated = html.replace(/(<header\b[^>]*>[\s\S]*?)(<\/header>)/u, `$1${button}$2`);
    } else {
      decorated = `<div class="mw-settings-help-bar">${button}</div>${html}`;
    }
  }
  const dataScript = renderHelpDeclarationScript(declaration);
  const lastClose = decorated.lastIndexOf("</section>");
  return lastClose >= 0
    ? `${decorated.slice(0, lastClose)}${dataScript}${decorated.slice(lastClose)}`
    : `${decorated}${dataScript}`;
}
