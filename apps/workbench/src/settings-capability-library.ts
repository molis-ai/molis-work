import { actionRefusalText } from "./permission-words.js";
import { icon, listArg, renderButton, renderSelect, renderSettingsSection, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { JudgmentRecord, JudgmentRulePlace } from "@molis-ai/molis-work-contracts/modules/functions";
import type { SettingsRenderPrimitives } from "./settings-renderer.js";
import type { WebProjectNavigation } from "./settings-navigation.js";
import { renderCallRow, type CallRowView } from "./settings-call-diagnostics.js";

/**
 * The two settings pages drawn from the action directory: 设置 › 全部能力 (`library`) and 设置 › 调用记录 (`history`).
 * Both live under /settings like every other platform page; `project` in their address is the scope they show.
 */
export type CapabilitySection = "library" | "history";
export interface CapabilitiesView {
  section: CapabilitySection;
  actions: readonly ActionView[];
  /** Display words and alternate names for search, keyed by the exact discovered record. */
  library_names?: readonly ReadonlyMap<ActionView, string>[];
  library_titles?: ReadonlyMap<ActionView, string>;
  library_descriptions?: ReadonlyMap<ActionView, string>;
  library_providers?: ReadonlyMap<ActionView, string>;
  selected?: ActionView;
  selection_error?: string;
  /** Where the selected judgment can be used in this scope, and where it is. */
  places?: readonly JudgmentRulePlace[];
  /** Home event actions that offer this capability. */
  offered_in?: readonly { provider: string; title: string }[];
  /** Saved references reported by their owners (workflow steps, Character scopes, client grants). */
  reported_usages?: readonly { usage_id: string; title: string; detail?: string; enabled: boolean; href?: string; reporter: string }[];
  usage_issues?: readonly string[];
  history?: readonly JudgmentRecord[];
  /** Recent calls in this scope: what was called, for whom, how it ended (`refused`: turned away, so it did not run). No inputs are kept; a message only for a command that ran and failed. */
  calls?: readonly CallRowView[];
  query: string;
  kind: string;
  /** Synthetic content is only supplied by the preview fixture. */
  preview?: boolean;
}

const kinds: Record<string, string> = { query: "workbench.capabilities.query", judgment: "workbench.capabilities.evaluation", operation: "workbench.capabilities.action", navigation: "workbench.capabilities.open-page" };

export function createCapabilitiesRenderer(p: SettingsRenderPrimitives, model: CapabilitiesView, project: WebProjectNavigation | null, projects: readonly WebProjectNavigation[]) {
  const { escapeHtml: e } = p;
  const libraryTitleText = (action: ActionView) => model.library_titles?.get(action) ?? action.action.title;
  const libraryDescriptionText = (action: ActionView) => model.library_descriptions?.get(action) ?? action.action.description;
  const libraryProviderText = (action: ActionView) => model.library_providers?.get(action) ?? action.provider.title;
  const libraryTitle = (action: ActionView) => e(libraryTitleText(action));
  const titleId = (action: ActionView, place: "index" | "detail") => model.library_titles?.has(action)
    ? ` id="${e(`library-${place}-${action.provider.provider_id}:${action.capability_id}`)}"` : "";
  function href(section: CapabilitySection, extra: Record<string, string> = {}): string {
    const query = new URLSearchParams({ ...(project ? { project: project.project_id } : {}), ...extra });
    return `/settings/${section}${query.size ? `?${e(query.toString())}` : ""}`;
  }
  const filters = { ...(model.query ? { q: model.query } : {}), ...(model.kind ? { kind: model.kind } : {}) };
  const categories = {
    all: uiText("workbench.kit.all"), skill: uiText("workbench.settings-skills.skills"), role: uiText("workbench.assistant-island.role"),
    prompt: uiText("workbench.settings-renderer.prompts"), tool: uiText("workbench.context-toolbar.tools"), mcp: uiText("workbench.kit.mcp"), action: uiText("workbench.kit.actions"),
  } as const;
  const actionType = model.kind && !Object.hasOwn(categories, model.kind) ? model.kind : "";
  const projectOptions = `<option value="">${uiText("workbench.capabilities.global-capabilities")}</option>${projects.map(item => `<option value="${e(item.project_id)}"${project?.project_id === item.project_id ? " selected" : ""}>${e(item.display_name)}</option>`).join("")}`;
  function scopeForm(): string {
    return `<form class="capability-filters" action="/settings/history" method="get"><label>${uiText("workbench.capabilities.scope")}${renderSelect({ name: "project", optionsHtml: projectOptions,
      attrs: { "aria-label": uiText.text("workbench.capabilities.capability-scope") } })}</label>${renderButton({
      label: uiText.text("workbench.capabilities.update-list"), type: "submit", variant: "secondary",
    })}</form>`;
  }
  function libraryToolbar() {
    const title = uiText("workbench.kit.all-capabilities");
    const category = actionType || model.selected && model.kind ? "action" : model.kind || "all";
    const tabs = model.preview ? "" : `<div class="kit-states" data-view-switch role="group" aria-label="${uiText("workbench.kit.filter-kind")}">${Object.entries(categories).map(([id, name]) =>
      `<button type="button" data-kit-category="${id}" aria-pressed="${id === category}">${name}</button>`).join("")}</div>`;
    return `<form class="kit-toolbar" action="/settings/library" method="get">
      <header class="settings-page-heading"><h1>${title}</h1><span data-kit-count></span></header>
      <select class="mw-select" data-slot="select" name="project" aria-label="${uiText("workbench.capabilities.capability-scope")}">${projectOptions}</select>
      <span class="kit-search">${icon("search")}<input type="search" name="q" class="mw-input" data-slot="input" data-kit-search value="${e(model.query)}" placeholder="${uiText("workbench.capabilities.name-purpose-provider")}" aria-label="${uiText("workbench.capabilities.search")}"></span>
      <span class="library-types"${category === "action" || model.preview ? "" : " hidden"}><select class="mw-select" data-slot="select" name="kind" aria-label="${uiText("workbench.capabilities.type")}"><option value="">${uiText("workbench.capabilities.all-types")}</option>${Object.keys(kinds).map(id => `<option value="${id}"${model.kind === id ? " selected" : ""}>${uiText.text(kinds[id]!)}</option>`).join("")}</select></span>
      <button class="mw-btn mw-btn--secondary" type="submit">${uiText("workbench.capabilities.update-list")}</button>
    </form>
    <div class="kit-tools">${tabs}<span class="kit-spacer"></span>
      <a class="capability-rules-link mw-btn mw-btn--ghost mw-btn--sm" href="${href("library").replace("/settings/library", "/settings/judgment-rules")}">${uiText("workbench.capabilities.edit-judgment-rules")}</a>
    </div>`;
  }
  function status(action: ActionView): string {
    return `<span class="capability-status${action.availability.available ? "" : " is-unavailable"}">${uiText(action.availability.available ? "workbench.capabilities.available" : "workbench.capabilities.unavailable")}</span>`;
  }
  const AUDIENCE: Record<string, string> = { user: "workbench.capabilities.used-directly-app-home", agent: "workbench.capabilities.built-agent-characters-can-select", workflow: "workbench.capabilities.workflows-can-call", mcp: "workbench.capabilities.external-mcp-clients-can-call-once-granted", plugin: "workbench.capabilities.other-plugins-can-call" };
  const link = (title: string, target?: string) => target?.startsWith("/") && !target.startsWith("//") ? `<a href="${e(target)}">${e(title)}</a>` : e(title);
  // Places of different plugins may read alike (user decision 94): each such place says which plugin it is from.
  const placeFrom = (place: JudgmentRulePlace) => (model.places ?? []).some(other => other.provider_id !== place.provider_id && (other.use_id === place.use_id || other.use_title === place.use_title))
    ? `<span class="capability-scene-from">${uiText("workbench.scene-choice.from-plugin", { plugin: place.provider_title })}</span>` : "";
  function uses(action: ActionView): string {
    const available = [
      ...action.action.audiences.filter(audience => AUDIENCE[audience]).map(audience => `<li><strong>${uiText(AUDIENCE[audience]!)}</strong></li>`),
      ...(model.offered_in ?? []).map(offer => `<li><strong>${uiText("workbench.capabilities.home-item")} · ${e(offer.title)}</strong><span>${e(offer.provider)}</span></li>`),
      ...(model.places ?? []).filter(place => place.state !== "on" && place.state !== "off").map(place => `<li><strong>${link(place.title, place.href)}</strong>${placeFrom(place)}<span>${e(place.use_title)}</span><span>${place.availability.available ? uiText("workbench.capabilities.compatible-contract") : e(actionRefusalText(place.availability, uiText.text))}</span></li>`),
    ];
    const used = [
      ...(model.places ?? []).filter(place => place.state === "on" || place.state === "off").map(place => `<li><strong>${link(place.title, place.href)}</strong>${placeFrom(place)}<span>${uiText(place.state === "on" ? "workbench.capabilities.enabled" : "workbench.capabilities.switched-off")}${place.availability.available ? "" : ` · ${e(actionRefusalText(place.availability, uiText.text))}`}</span></li>`),
      ...(model.reported_usages ?? []).map(usage => `<li><strong>${link(usage.title, usage.href)}</strong>${usage.detail ? `<span>${e(usage.detail)}</span>` : ""}<span>${e(usage.reporter)} · ${uiText(usage.enabled ? "workbench.capabilities.enabled" : "workbench.capabilities.switched-off")}</span></li>`),
    ];
    const noPlaces = action.action.kind === "judgment" && !model.places?.length ? `<p>${uiText("workbench.capabilities.no-consumer-scenes-registered-scope-choose-project-check")}</p>` : "";
    const permissions = action.action.permissions.length
      ? uiText("common.generated.formatted", { value: listArg(action.action.permissions) })
      : uiText("workbench.capabilities.no-additional-permissions");
    return `<dl class="capability-facts" aria-label="${uiText("workbench.capabilities.call-requirements")}">
      <dt>${uiText("workbench.capabilities.compatible-uses")}</dt>
      <dd>${available.length ? `<ul class="capability-uses">${available.join("")}</ul>` : uiText("workbench.capabilities.only-its-own-plugin-uses-capability")}${noPlaces}</dd>
      <dt>${uiText("workbench.capabilities.capability-scope")}</dt>
      <dd>${uiText(action.action.scope === "home" ? "workbench.capabilities.everywhere" : "workbench.capabilities.project")}</dd>
      <dt>${uiText("workbench.capabilities.required-permissions")}</dt><dd>${permissions}</dd>
      <dt>${uiText("workbench.capabilities.current-uses")}</dt>
      <dd>${used.length ? `<ul class="capability-uses">${used.join("")}</ul>` : uiText("workbench.capabilities.nothing-scope-uses-yet")}
      ${(model.usage_issues ?? []).map(issue => `<p class="capability-unavailable" role="status">${e(issue)}</p>`).join("")}</dd>
      </dl>`;
  }
  function detail(action: ActionView): string {
    const properties = action.action.input_schema.properties as Record<string, Record<string, unknown>> | undefined;
    const required = action.action.input_schema.required as readonly string[] | undefined;
    const schema = (label: string, value: unknown) => `<details class="mw-disclosure capability-contract"><summary>${uiText(label)}</summary><pre>${e(JSON.stringify(value, null, 2))}</pre></details>`;
    const fields = properties && Object.keys(properties).length
      ? `<dl class="capability-fields">${Object.entries(properties).map(([name, field]) => `<div><dt><code>${e(name)}</code><small>${uiText(required?.includes(name) ? "workbench.capabilities.required" : "workbench.capabilities.optional")}</small></dt><dd>${e(typeof (field.description ?? field.title) === "string" ? String(field.description ?? field.title) : field.type ?? uiText.text("workbench.capabilities.structured-input"))}</dd></div>`).join("")}</dl>`
      : `<p>${uiText("workbench.capabilities.review-input-contract-supply-required-parameters")}</p>`;
    return `<article class="capability-detail"><a class="capability-back" href="${href("library", filters)}">${icon("back")}${uiText("workbench.capabilities.back-capabilities")}</a>
      <header><h2${titleId(action, "detail")}>${libraryTitle(action)}</h2>
        <div class="capability-detail-meta kit-source">${status(action)}<span>${uiText(kinds[action.action.kind]!)}</span><span>${e(libraryProviderText(action))}</span></div>
        ${libraryDescriptionText(action) === libraryTitleText(action) ? "" : `<p class="kit-description">${e(libraryDescriptionText(action))}</p>`}</header>
      ${!action.availability.available ? `<p class="capability-unavailable" role="status">${e(actionRefusalText(action.availability, uiText.text))}</p>` : ""}
      <section class="mw-section-well kit-records">${uses(action)}
      <details class="mw-disclosure capability-contract">
        <summary>${uiText("workbench.capabilities.technical-details")}</summary>
        <p>${uiText("workbench.capabilities.capability-identity")} <code>${e(action.capability_id)}</code></p>
        <h3>${uiText("workbench.capabilities.required-input")}</h3>${fields}
        ${schema("workbench.capabilities.view-input-contract", action.action.input_schema)}
        ${action.action.output_schema ? schema("workbench.capabilities.view-result-contract", action.action.output_schema) : `<p>${uiText("workbench.capabilities.capability-does-not-declare-fixed-result-structure")}</p>`}
      </details></section></article>`;
  }
  function library(): string {
    const needle = model.query.trim().toLocaleLowerCase();
    const actions = model.actions.filter(item => {
      if (actionType && item.action.kind !== actionType) return false;
      if (!needle) return true;
      const words = [item.action.title, libraryTitleText(item), item.action.description, libraryDescriptionText(item),
        item.provider.title, libraryProviderText(item), item.capability_id];
      for (const names of model.library_names ?? []) words.push(names.get(item) ?? "");
      return words.join(" ").toLocaleLowerCase().includes(needle);
    });
    const rows = actions.map(action => {
      const target = href("library", { ...filters, action: action.capability_id, provider: action.provider.provider_id });
      const current = action.capability_id === model.selected?.capability_id && action.provider.provider_id === model.selected.provider.provider_id;
      const provider = e(libraryProviderText(action));
      return `<a class="capability-row" href="${target}" data-purpose="${e(libraryDescriptionText(action))}"${current ? ' aria-current="true"' : ""}><small title="${provider}">${provider}</small><strong${titleId(action, "index")}>${libraryTitle(action)}</strong>${status(action)}</a>`;
    });
    const empty = `<div class="settings-empty"><strong>${uiText(model.actions.length ? "workbench.capabilities.no-matching-capabilities" : "workbench.capabilities.no-capabilities-scope")}</strong><span>${uiText("workbench.capabilities.try-another-search-choose-different-project")}</span></div>`;
    const error = model.selection_error ? `<div class="capability-empty"><a class="capability-back" href="${href("library", filters)}">${uiText("workbench.capabilities.back-capabilities")}</a><h2>${uiText("workbench.capabilities.capability-unavailable")}</h2><p>${e(model.selection_error)}</p></div>` : "";
    // Keep the host-rendered links usable on their own, including the static catalog preview.
    const live = !model.preview && !model.selection_error && (!model.selected || actions.includes(model.selected));
    return `<section class="settings-document kit-library kit-settings capability-library${model.selected || error ? " kit-reading" : ""}" ${live ? 'data-kit-settings data-kit-section="library"' : ""} data-project="${e(project?.project_id ?? "")}" aria-label="${uiText("workbench.capabilities.capabilities-2")}">
      ${libraryToolbar()}
      <div data-kit-notice hidden></div><div data-kit-body></div>
      <div class="capability-index">
        ${model.preview ? `<p role="status">${uiText("workbench.capabilities.interactive-preview-sample-data-no-real-operations")}</p>` : ""}
        ${model.selected ? detail(model.selected) : error}
        <p class="capability-count" role="status">${uiText("workbench.capabilities.count-count", { count: actions.length })}</p>
        <nav class="capability-links">${rows.join("")}</nav>${rows.length ? "" : empty}
      </div>
      <p class="kit-note library-note">${uiText("workbench.capabilities.see-what-each-capability-does-what-requires")}</p>
    </section>`;
  }
  function history(): string {
    const calls = model.calls ?? [];
    const views = [
      { id: "actions", label: uiText.text("workbench.capabilities.actions-view"), count: calls.length },
      { id: "judgments", label: uiText.text("workbench.capabilities.judgments"), count: model.history?.length ?? 0 },
    ];
    const callList = calls.length ? `<div class="capability-history">${calls.map(row => renderCallRow(row, p, undefined, project?.project_id)).join("")}</div>`
      : `<div class="settings-empty"><strong>${uiText("workbench.capabilities.no-operations-have-run-scope-yet")}</strong><span>${uiText("workbench.capabilities.operations-run-app-home-workflows-agent-mcp-appear")}</span></div>`;
    const judgments = model.history?.length ? `<div class="capability-history">${model.history.map(row => `<article><header><strong>${e(row.function_key)}</strong><span>${e(row.outcome)}</span></header><p>${e(row.use_id ?? uiText.text("workbench.capabilities.direct-call"))} · ${e(row.subject.id)}</p><time datetime="${e(row.created_at)}">${e(row.created_at)}</time>${row.error_code ? `<p>${uiText("workbench.capabilities.reason-failure", { code: row.error_code })}</p>` : ""}${row.suggested_behavior_ids.length ? `<p>${uiText("workbench.capabilities.recommendation", { ids: listArg(row.suggested_behavior_ids) })}</p>` : ""}</article>`).join("")}</div>`
      : `<div class="settings-empty"><strong>${uiText("workbench.capabilities.no-judgment-records-scope")}</strong><span>${uiText("workbench.capabilities.records-appear-here-after-rule-runs-saves-its")}</span></div>`;
    return `<section class="settings-document"><header class="settings-heading"><h1>${uiText("workbench.capabilities.call-history")}</h1><p>${uiText("workbench.capabilities.recent-operations-saved-judgments-only-who-called-what")}</p><p>${uiText("workbench.capabilities.each-record-has-diagnostic-id-copy-look-up", { link: "\uFFF0" }).replace("\uFFF0", `<a href="${e(p.settingsContextHref("/settings/diagnostics", project))}">${uiText("workbench.capabilities.settings-diagnostics")}</a>`)}</p>${scopeForm()}</header>`
      + `<div data-history-views><div class="mw-toggle-group settings-segmented" data-view-switch role="group" hidden aria-label="${uiText("workbench.capabilities.call-history")}">${views.map(({ id, label, count }) =>
        renderButton({ label: uiText.text("workbench.capabilities.view-count", { label, count }), variant: "ghost",
          attrs: { "data-history-view": id, "aria-pressed": String(id === "actions") } })).join("")}</div>
        ${views.map(({ id, label }) => renderSettingsSection({ title: label, attrs: { "data-history-list": id },
          body: id === "actions" ? callList : judgments })).join("")}</div></section>`;
  }
  return { library, history };
}
