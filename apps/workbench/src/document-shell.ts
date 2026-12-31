import { NO_FAVICON_LINK, escapeHtml, prefixLocalLinks, renderList, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiPageContribution, UiRenderRequest, UiSlotDescriptor, WorkbenchDocumentRenderRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ProjectPluginId } from "@molis-ai/molis-work-contracts/modules/projects";
import { renderLanguageHead } from "./language-resource.js";
import type { createWorkbenchLocale, WebLocale } from "./i18n.js";
import type { WebProjectNavigation } from "./settings-navigation.js";
import type { UnavailablePluginStage } from "./unavailable-plugin-stage.js";
import type { PluginDirectory } from "./plugin-directory.js";

/** The words and formats of the request being rendered; the Host binds them, the workbench only reads them. */
export type RendererLocale = Pick<ReturnType<typeof createWorkbenchLocale>, "htmlLang" | "dateTimeLocale" | "localeSwitchHref"> & { currentLocale(): WebLocale; readText: typeof uiText.text };

export function controlTokenMeta(controlToken: string): string {
  return `<meta name="molis-work-page-session" content="${escapeHtml(controlToken)}">`;
}

/** The small string helpers every page of the workbench shares: a date in the request's locale, an empty-aware list, and the page's local links. */
export function createRendererHelpers(ports: {
  readText: RendererLocale["readText"];
  dateTimeLocale: RendererLocale["dateTimeLocale"];
}) {
  const { dateTimeLocale } = ports;

  function formatDate(value: string | null | undefined): string {
    if (!value) return uiText.text("workbench.renderer-helpers.not-recorded");
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return new Intl.DateTimeFormat(dateTimeLocale(), {
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(date);
  }

  return { formatDate, renderList, prefixLocalLinks };
}

/** A prepared contribution and its original producer, valid only while the Host composes this page. */
export interface PreparedStageView extends UiPageContribution {
  readonly producer?: string;
  readonly projection?: string;
}

export interface MolisWorkWebView {
  page_owner?: string;
  page_stage?: import("./declared-stages.js").RenderedStagePage;
  cli_availability?: Record<string, boolean>;
  initial_plugin?: string;
  enabled_plugins?: ProjectPluginId[];
  shown_plugins?: readonly string[];
  pinned_plugins?: readonly string[];
  project_plugin_revision?: string;
  can_manage_project_plugins?: boolean;
  /** A team's space has no discussion on this computer: its page then offers none. */
  discussion?: false;
  team_composer_drafts?: true;
  workbench_space?: "local" | "personal" | "team";
  first_run?: import("./project-home.js").FirstRunCard;
  home_rows?: boolean;
  plugin_stages?: readonly string[];
  unavailable_plugin_stages?: readonly UnavailablePluginStage[];
  plugin_stage_views?: Readonly<Record<string, PreparedStageView | null>>;
  plugin_stage_surfaces?: ReadonlyArray<Pick<UiRenderRequest, "contribution_id" | "surface">>;
  plugin_directory?: PluginDirectory;
  dynamic_plugin_settings?: readonly import("./settings-view.js").DynamicPluginSettingsNavItem[];
  project: WebProjectNavigation | null;
  projects: WebProjectNavigation[];
  route_prefix: string;
  demo: boolean;
  stage_data?: Readonly<Record<string, unknown>>;
  stage_request?: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export const WORKBENCH_UI_SLOTS = {
  main: { slot_id: "workbench.main", accepts: ["declarative-html"] },
  overlay: { slot_id: "workbench.overlay", accepts: ["declarative-html"] },
  settings: { slot_id: "workbench.settings", accepts: ["declarative-html"] },
  /** One tab of the side panel (specs/archive/side-panel D13): served in its own document, sized and placed by the Host. */
  side: { slot_id: "workbench.side", accepts: ["declarative-html"] },
  /** One block on the person's home page (decision 132): served in its own document, placed and sized by the person. */
  home: { slot_id: "workbench.home", accepts: ["declarative-html"] },
} as const satisfies Record<string, UiSlotDescriptor>;

function renderAttributes(attributes: WorkbenchDocumentRenderRequest["body_attributes"]): string {
  return Object.entries(attributes ?? {})
    .filter((entry): entry is [string, string | boolean] => entry[1] !== null && entry[1] !== undefined && entry[1] !== false)
    .map(([name, value]) => value === true ? ` ${name}` : ` ${name}="${escapeHtml(String(value))}"`).join("");
}

export { NO_FAVICON_LINK };

/** Interactions start only after this document joins the current account's page cohort. */
export const ACCOUNT_REGISTRATION_BODY = " inert data-account-registering";

/** Stable document shell, shared by native and installed app surfaces. */
export function renderWorkbenchDocument(request: WorkbenchDocumentRenderRequest, { languageScript = true }: { languageScript?: boolean } = {}): string {
  return `${request.preamble_html ?? ""}<!doctype html>
<html lang="${escapeHtml(request.lang)}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  ${NO_FAVICON_LINK}
  ${request.head_before_title_html ?? ""}
  <title>${escapeHtml(request.title)}</title>
  ${languageScript ? renderLanguageHead(request.lang) : ""}
  ${request.head_html ?? ""}
</head>
  <body${renderAttributes(request.body_attributes)}>
${request.body_html}
</body>
</html>`;
}

/** Semantic environment badge rendered by the Workbench shell when running in dev or test environment. */
export function renderShellEnvironmentBadge(environment?: "dev" | "test"): string {
  if (environment === "test") {
    return `<div class="mw-env-badge" data-env-badge="test" role="note">${uiText("workbench.shell.env-badge-test")}</div>`;
  }
  if (environment === "dev") {
    return `<div class="mw-env-badge" data-env-badge="dev" role="note">${uiText("workbench.shell.env-badge-dev")}</div>`;
  }
  return "";
}

/** Compose the document's initial account-registration barrier at its shell owner. */
export function createWorkbenchDocumentRenderer(
  accountRegistration = false,
  environmentName?: () => "dev" | "test" | undefined,
): typeof renderWorkbenchDocument {
  return (request, options) => renderWorkbenchDocument({
    ...request,
    body_attributes: {
      ...request.body_attributes,
      ...(accountRegistration ? { inert: true, "data-account-registering": true } : {}),
    },
    body_html: `${request.body_html}${renderShellEnvironmentBadge(environmentName?.())}`,
  }, options);
}
