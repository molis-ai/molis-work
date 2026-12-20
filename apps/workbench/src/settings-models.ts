import { format, listArg, t as uiText, renderButton, renderCard, renderChoice, renderSettingRow, renderSettingsSection, renderStatusMark, renderSwitch, type MwStatusTone, type PluginIconName, type StateRingState } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {
  ModelApiFormat,
  ModelProviderCheck,
  ModelProviderHealth,
  ModelProviderRecord,
  ModelProviderStatus,
  ModelPromptCacheMode,
  ModelRecord,
  ModelThinkingMode,
} from "@molis-ai/molis-work-contracts/modules/model-providers";
import { TEXT_MODEL_API_FORMATS, ASSUMED_MODEL_WINDOW_TOKENS, COMPACT_AT_PERCENT, DEFAULT_PROMPT_CACHE_MODE, promptCacheIsClientControlled } from "@molis-ai/molis-work-contracts/modules/model-providers";
import { renderCollapsible, renderCombobox, renderDialog } from "@molis-ai/molis-work-design-system";
import type { ConnectorConnectionView } from "@molis-ai/molis-work-contracts/services/connector-host";
import { renderPriceEditor } from "./model-price-fields.js";
import { modelMarkSprite, providerMark } from "./model-provider-marks.js";
import { renderConnectionProgress } from "./service-connection-parts.js";

/**
 * The model settings page: which providers exist, what each speaks, and which models they offer.
 *
 * Laid out as the service-connection decision's plan A (specs/assistant-service-connections §13.1): a provider asks only for
 * what it needs on the default path (a key, said where to get it, and the models), a saved one says in four plain rows whose key
 * it uses, whether it answers (with when it was checked), what it can do and who uses it, and the address, format, cache and
 * thinking modes and the raw check sit in the folded 高级 at the bottom. A draft whose template cannot know the address or format
 * asks for those on the default path too (§13.2: they are the basic configuration when nothing fills them in).
 *
 * The API key is never rendered. The field shows whether one is stored and nothing more — a page that echoed the key would put
 * it in every screenshot, cache and view-source.
 */

export interface ModelSettingsPrimitives {
  readText(text: string, values?: Record<string, string | number>): string;
  escape(value: unknown): string;
  icon(name: PluginIconName): string;
}

/**
 * One provider choice the Host offers, as the page draws it. The Host owns the catalog (names, addresses, model names);
 * the page is told the name to show and what the template fills in, so it can say what is still missing, and never sees
 * an address.
 */
export interface ModelTemplateChoice {
  readonly template_id: string;
  /** The Chinese wording is the key the page translates; a brand name with no Chinese is the same in every language. */
  readonly display_name: string;
  /** Whether choosing it fills the Base URL; the blank forms for a request shape do not. */
  readonly fills_base_url: boolean;
  /** Whether choosing it fills a model ID the provider keeps stable. */
  readonly fills_model: boolean;
  /** A model served on this machine, reached without a key (D-30): the form asks for none. */
  readonly no_key?: true;
}

export interface ModelSettingsModel {
  readonly providers: readonly ModelProviderRecord[];
  readonly provider_template_ids?: Readonly<Record<string, string | undefined>>;
  readonly health: readonly ModelProviderHealth[];
  /** The one-click choices the Host offers, in the order shown. */
  readonly templates: readonly ModelTemplateChoice[];
  readonly draft_provider?: ModelProviderRecord;
  /** The provider template the draft started from, shown as chosen. Null for a blank form. */
  readonly draft_template_id?: string | null;
  /** A specific provider opens its editor. With no selection, show the saved list or the first-run picker. */
  readonly selected_provider_id: string | null;
  readonly connections?: readonly ConnectorConnectionView[];
  readonly selected_connection_ids?: Readonly<Record<string, string>>;
  /** Each model-api connection's `updated_at` revision (by `connection_id`), guarding `store.retarget` against concurrent edits. */
  readonly connection_updated_at?: Readonly<Record<string, string>>;
  /** Where to get a key for the provider shown (a Chinese key the page translates), from the Host's template catalog. */
  readonly key_hint?: string;
  /** Whether that provider's address is the one its template fills in; a custom or proxy address is not said to be the template's. */
  readonly address_from_template?: boolean;
  readonly primitives: ModelSettingsPrimitives;
}

const API_FORMATS: ReadonlyArray<{ value: ModelApiFormat; label: string }> = [
  { value: "anthropic-messages", label: "Anthropic Messages (/v1/messages)" },
  { value: "openai-chat-completions", label: "OpenAI Chat Completions (/chat/completions)" },
  { value: "openai-images", label: "OpenAI Images (/images/generations)" },
  { value: "gemini-images", label: "Gemini Images (:generateContent)" },
  { value: "typesafe", label: "TypeSafe (/v1/systemone)" },
];

const PROMPT_CACHE_MODES: ReadonlyArray<{ value: ModelPromptCacheMode; label: string }> = [
  { value: "off", get label() { return uiText.text("workbench.settings-models.prompt-cache-off"); } },
  { value: "best-effort", get label() { return uiText.text("workbench.settings-models.prompt-cache-best-effort"); } },
  { value: "required", get label() { return uiText.text("workbench.settings-models.prompt-cache-required"); } },
];

/** The first key's three steps, the same names the component board's key specimen uses. */
const keySteps = (local: boolean) => [local ? uiText.text("workbench.settings-models.model-id") : uiText.text("workbench.settings-models.enter-key"),
  local ? uiText.text("workbench.settings-models.check-service") : uiText.text("workbench.settings-models.check-key"), uiText.text("workbench.settings-models.ready")] as const;

/** Status maps to the family colours already in the palette, never to new ones. */
const STATUS_TONE: Record<ModelProviderStatus, MwStatusTone> = {
  ready: "done",
  "needs-credential": "attention",
  "credential-unavailable": "attention",
  "no-models": "attention",
  disabled: "idle",
};

const STATUS_RING: Record<ModelProviderStatus, StateRingState> = { ready: "ready", "needs-credential": "reauth", "credential-unavailable": "unavailable", "no-models": "unavailable", disabled: "disabled" };

/** A failed check's reason (`ModelProviderCheck.code`) in the person's words, with the ring and tone it shows in. */
const CHECK_FAILURES: Readonly<Record<string, readonly [() => string, StateRingState, MwStatusTone]>> = {
  "model_provider.key_rejected": [() => uiText.text("workbench.settings-models.check-key-rejected"), "failed", "blocked"],
  "model_provider.permission_denied": [() => uiText.text("workbench.settings-models.check-permission-denied"), "failed", "blocked"],
  // An account the provider says is out of credit has its own reason; a bare 429 can still be either, so it says both (§13.2, user 11-05).
  "model_provider.quota_exhausted": [() => uiText.text("workbench.settings-models.check-quota-exhausted"), "failed", "attention"],
  "model_provider.rate_limited": [() => uiText.text("workbench.settings-models.check-rate-limited"), "retrying", "hold"],
  "model_provider.request_refused": [() => uiText.text("workbench.settings-models.check-request-refused"), "failed", "attention"],
  "model_provider.provider_failed": [() => uiText.text("workbench.settings-models.check-provider-failed"), "failed", "attention"],
  "model_provider.unreachable": [() => uiText.text("workbench.settings-models.check-unreachable"), "unavailable", "attention"],
  "model_provider.keyless_remote": [() => uiText.text("workbench.settings-models.check-keyless-remote"), "failed", "attention"],
  "model_provider.timed_out": [() => uiText.text("workbench.settings-models.check-timed-out"), "unavailable", "attention"],
  "model_provider.response_invalid": [() => uiText.text("workbench.settings-models.check-response-invalid"), "failed", "attention"],
  "model_provider.context_overflow": [() => uiText.text("workbench.settings-models.check-context-overflow"), "failed", "attention"],
  "model_provider.content_refused": [() => uiText.text("workbench.settings-models.check-content-refused"), "failed", "attention"],
  "model_provider.output_truncated": [() => uiText.text("workbench.settings-models.check-output-truncated"), "failed", "attention"],
};

export function renderModelSettingsDocument(model: ModelSettingsModel): string {
  const { draft_provider: draft } = model;
  const selected = draft ?? model.providers.find(provider => provider.provider_id === model.selected_provider_id);
  const first = !model.providers.length && !selected;
  const showChoices = first ? "" : " hidden";
  const picking = Boolean(draft) || !selected;
  const back = selected ? renderButton({
    variant: "link", icon: "chevron-left",
    label: draft ? uiText.text("workbench.settings-models.choose-provider") : uiText.text("workbench.settings-models.custom-providers"),
    attrs: draft ? { "data-model-choose": "" } : { "data-model-back": "" },
  }) : "";
  const refresh = renderButton({ variant: "ghost", icon: "refresh", iconOnly: true,
    label: uiText.text("workbench.settings-models.refresh-provider-configuration"), attrs: { "data-model-refresh": "" } });
  const manage = selected || first ? "" : `<div class="model-settings-actions" data-model-main>
    ${refresh}
    ${renderButton({ variant: "primary", label: uiText.text("workbench.settings-models.add-provider"), icon: "plus", attrs: { "data-model-choose": "" } })}
  </div>`;
  const title = picking && model.providers.length
    ? `<span data-model-main>${uiText("workbench.settings-models.models")}</span><span data-model-selection hidden>${uiText("workbench.settings-models.add-provider")}</span>`
    : uiText("workbench.settings-models.models");
  return `<section class="settings-document model-settings-document" aria-labelledby="settings-title" data-model-settings>
    ${modelMarkSprite}
    <header class="settings-heading">
      <div class="model-settings-head">
        ${back ? `<span data-model-main>${back}</span>` : ""}
        <div class="settings-heading-title"><h1 id="settings-title">${title}</h1></div>
        ${manage}
        ${picking ? `<div class="model-settings-actions" data-model-selection${showChoices}>
          ${first ? refresh : ""}
          ${renderButton({ variant: "secondary", icon: "tune", label: uiText.text("workbench.settings-models.manual"), attrs: { "data-model-add-provider": "" } })}
        </div>` : ""}
      </div>
      ${!selected && !first ? `<p data-model-main>${uiText("workbench.settings-models.configure-model-providers")}</p>` : ""}
      ${picking ? `<p data-model-selection${showChoices}>${uiText("workbench.settings-models.select-intro")}</p>` : ""}
    </header>
    <p role="status" aria-live="polite" data-model-status></p>
    <div data-model-released hidden><p></p><button class="mw-btn" type="button" data-model-released-remove>${uiText("workbench.settings-models.remove-old-key")}</button><button class="mw-btn mw-btn--ghost" type="button" data-model-released-keep>${uiText("workbench.settings-models.keep")}</button></div>
    ${picking ? `<div data-model-selection${showChoices}${first ? " data-model-detail-empty" : ""}>
      ${renderTemplateChoices(model)}
      ${first ? "" : renderButton({ variant: "link", icon: "chevron-left", className: "model-resume",
        label: draft ? uiText.text("workbench.settings-models.continue-editing") : uiText.text("workbench.settings-models.custom-providers"),
        attrs: { "data-model-resume": "" } })}
    </div>` : ""}
    ${first ? "" : `<div data-model-main>${selected ? renderProviderDetail(selected, model, Boolean(draft)) : renderProviderList(model) + renderFallback(model)}</div>`}
  </section>`;
}

/** Usable text models in the order the Host takes its default from: the first is the default a call that names no model uses. */
function usableTextModels(model: ModelSettingsModel): Array<{ provider: ModelProviderRecord; model: ModelRecord }> {
  return model.providers.filter((provider) => provider.enabled && TEXT_MODEL_API_FORMATS.includes(provider.api_format)
    && model.health.find((entry) => entry.provider_id === provider.provider_id)?.status === "ready")
    .flatMap((provider) => provider.models.filter((row) => row.enabled).map((row) => ({ provider, model: row })));
}

/**
 * 备用模型 (104-1): off unless the person picks one, and picking one asks them, on one screen, to confirm where their materials would
 * go. The script reads the saved choice and writes it through the assistant preferences; with fewer than two usable models there is
 * nothing to fall back to, so there is no row.
 */
function renderFallback(model: ModelSettingsModel): string {
  const { primitives: p } = model;
  const [primary, ...others] = usableTextModels(model);
  if (!primary || others.length === 0) return "";
  const name = (choice: { provider: ModelProviderRecord; model: ModelRecord }) => `${choice.provider.display_name} · ${choice.model.display_name ?? choice.model.model_id}`;
  const options = others.map((choice) => `<option value="${p.escape(JSON.stringify([choice.provider.provider_id, choice.model.model_id]))}"
    data-origin="${p.escape(new URL(choice.provider.base_url).origin)}" data-service="${p.escape(choice.provider.display_name)}">${p.escape(name(choice))}</option>`).join("");
  const fact = (term: string, value: string) => `<div class="model-fallback-fact"><dt>${uiText(term)}</dt><dd>${value}</dd></div>`;
  return renderSettingsSection({ className: "model-fallback", attrs: { "data-model-fallback": "" }, body: `
    ${renderSettingRow({ name: uiText.text("workbench.settings-models.fallback"), hint: uiText.text("workbench.settings-models.fallback-effect"), label: true,
      detail: `<span class="model-fallback-note" data-model-fallback-note hidden></span>`,
      control: `<select class="mw-select" data-model-fallback-choice disabled><option value="">${uiText("workbench.settings-models.fallback-off")}</option>${options}</select>` })}
    <p class="settings-form-error" data-model-fallback-error role="alert" hidden></p>
    ${renderDialog({ labelledBy: "model-fallback-confirm-title", title: uiText.text("workbench.settings-models.fallback-confirm-title"),
      attrs: { "data-model-fallback-confirm": "" },
      body: `<dl class="model-fallback-facts">
        ${fact("workbench.settings-models.fallback-primary", p.escape(name(primary)))}
        ${fact("workbench.settings-models.fallback-backup", "<span data-model-fallback-backup-name></span>")}
        ${fact("workbench.settings-models.fallback-receiver", "<span data-model-fallback-receiver></span>")}
        ${fact("workbench.settings-models.fallback-sends", uiText("workbench.settings-models.fallback-sends-what"))}
        ${fact("workbench.settings-models.fallback-cost", uiText("workbench.settings-models.fallback-cost-who"))}
      </dl>`,
      footer: `${renderButton({ label: uiText.text("common.control.cancel"), variant: "ghost", type: "submit", attrs: { value: "cancel" } })}
        ${renderButton({ label: uiText.text("workbench.settings-models.fallback-confirm"), variant: "primary", type: "submit", key: "↵", attrs: { value: "confirm" } })}` })}` });
}

function renderProviderStatus(health: ModelProviderHealth | undefined): string {
  if (!health) return "";
  const status = health.status;
  const label = status === "needs-credential" ? uiText.text("workbench.settings-models.no-key-yet")
    : status === "credential-unavailable" ? uiText.text("workbench.settings-models.cant-read-key")
    : status === "no-models" ? uiText.text("workbench.settings-models.no-model-turned")
    : status === "disabled" ? uiText.text("workbench.settings-models.switched-off")
    : uiText.text("workbench.settings-models.configured");
  return renderStatusMark({ state: STATUS_RING[status], tone: STATUS_TONE[status], plain: true, label,
    labelAttrs: { title: health.detail || label } });
}

/** A usable configuration need not have made a request. Only a current check proves connectivity. */
function renderListStatus(health: ModelProviderHealth | undefined): string {
  if (health?.status !== "ready") return renderProviderStatus(health);
  const check = health.last_check;
  if (!check?.current) return renderStatusMark({ state: "idle", tone: "quiet", plain: true,
    label: uiText.text("workbench.settings-models.unchecked") });
  if (check.outcome === "connected") return renderStatusMark({ state: "connected", tone: "done", plain: true,
    label: uiText.text("workbench.settings-models.connected") });
  const [, state, tone] = CHECK_FAILURES[check.code ?? ""] ?? [undefined, "failed", "attention"] as const;
  return renderStatusMark({ state, tone, plain: true, label: uiText.text("workbench.settings-models.check-failed") });
}

function renderProviderList(model: ModelSettingsModel): string {
  const { primitives: p } = model;
  const rows = model.providers.map((provider) => {
    const health = model.health.find((entry) => entry.provider_id === provider.provider_id);
    const enabled = provider.models.filter(row => row.enabled).map(row => row.display_name ?? row.model_id);
    return `<button type="button" class="model-provider-row" data-model-provider="${p.escape(provider.provider_id)}">
      ${providerMark(model.provider_template_ids?.[provider.provider_id], p.icon("package"))}
      <span class="model-provider-name">${p.escape(provider.display_name)}<small>${enabled.length ? format.list(enabled) : uiText("workbench.settings-models.no-model-turned")}</small></span>
      ${renderListStatus(health)}
      ${p.icon("chevron-right")}
    </button>`;
  }).join("");
  return renderSettingsSection({ title: uiText.text("workbench.settings-models.custom-providers"),
    className: "model-provider-list", body: rows });
}

/** The catalog owns the order and labels. Group by what the form requires, never by the translated name. */
function renderTemplateChoices(model: ModelSettingsModel): string {
  const { primitives: p, templates } = model;
  if (!templates.length) return `<p>${uiText("workbench.settings-models.no-providers-configured-yet")}</p>`;
  const group = (kind: string, title: string, hint: string, items: readonly ModelTemplateChoice[]) =>
    items.length ? renderSettingsSection({ title, className: `model-templates model-templates--${kind}`,
      action: `<span class="model-field-hint">${p.escape(hint)}</span>`,
      body: items.map(template => {
        const fallback = template.fills_base_url ? "package" : template.template_id === "anthropic-compatible" ? "message" : "code";
        // The full catalog name stays accessible, even when there is only room for the wordmark.
        const short = template.template_id === "qwen" ? uiText.text("workbench.settings-models.short-qwen")
          : template.template_id === "kimi" ? uiText.text("workbench.settings-models.short-kimi")
          : template.template_id === "glm" ? uiText.text("workbench.settings-models.short-glm") : undefined;
        return `<div class="model-option">
          ${providerMark(template.template_id, p.icon(fallback))}
          ${renderChoice({ label: template.display_name, selected: template.template_id === model.draft_template_id,
            attrs: { "data-model-template": template.template_id,
              ...(short ? { "data-short-label": short, "aria-label": template.display_name, title: template.display_name } : {}) } })}
          ${p.icon("chevron-right")}
        </div>`;
      }).join("") }) : "";
  return `<div class="model-choices" role="group" aria-label="${uiText(model.draft_provider ? "workbench.settings-models.start-common-provider" : "workbench.settings-models.common-providers")}">
    ${group("cloud", uiText.text("workbench.settings-models.cloud"), uiText.text("workbench.settings-models.key-required"), templates.filter(t => !t.no_key && t.fills_base_url))}
    ${group("local", uiText.text("workbench.settings-models.local"), uiText.text("workbench.settings-models.key-free"), templates.filter(t => t.no_key))}
    ${group("custom", uiText.text("workbench.settings-models.compatible"), uiText.text("workbench.settings-models.custom-address"), templates.filter(t => !t.no_key && !t.fills_base_url))}
  </div>`;
}

function renderProviderDetail(provider: ModelProviderRecord, model: ModelSettingsModel, draft: boolean): string {
  const { primitives: p } = model;
  const id = p.escape(provider.provider_id);
  const health = model.health.find((entry) => entry.provider_id === provider.provider_id);
  const hasCredential = health?.credential_status === "present" || health?.status === "ready";
  // A draft is told what its template cannot know: the address unless the template fills it, the format only on the blank form.
  const template = draft ? model.templates.find((choice) => choice.template_id === model.draft_template_id) ?? null : undefined;
  const askAddress = draft && template?.fills_base_url !== true, askFormat = draft && template === null;
  const name = `<div class="model-field"><label for="model-provider-name">${uiText("workbench.settings-models.name")}</label><input class="mw-input" id="model-provider-name" data-model-name value="${p.escape(provider.display_name)}"></div>`;
  const noKey = `<div class="model-field">${renderSwitch({ label: uiText.text("workbench.settings-models.no-key-needed-local-service"), checked: provider.auth_mode === "none", attrs: { "data-model-no-key": provider.provider_id } })}
    <p class="model-field-note">${uiText("workbench.settings-models.local-service-no-key-only-this-computer")}</p></div>`;
  const connection = [
    askFormat ? "" : name,
    askAddress ? "" : renderAddressField(provider, p, model.address_from_template === true
      ? uiText.text("workbench.settings-models.filled-template-change-only-proxy-own-deployment") : uiText.text("workbench.settings-models.services-api-address-change-here-when-switch-proxy")),
    askFormat ? "" : renderFormatField(provider, p),
    template || !draft ? noKey : "",
  ].join("");
  const advanced = `${connection ? `<section class="model-advanced-group">
      <h3>${uiText("workbench.settings-models.interface-settings")}</h3>${connection}
    </section>` : ""}
    <section class="model-advanced-group">
      <h3>${uiText("workbench.settings-models.model-behavior")}</h3>
      ${renderPromptCacheField(provider, p)}
      ${renderThinkingField(provider, p)}
    </section>
    ${draft ? "" : renderDiagnostics(provider, health, model, p)}`;
  // Removal undo can restore only what was saved, never a draft key or changes in the live form.
  const restore = draft ? "" : p.escape(JSON.stringify({
    check_connection: false, display_name: provider.display_name, base_url: provider.base_url,
    api_format: provider.api_format, enabled: provider.enabled, prompt_cache: provider.prompt_cache,
    thinking: provider.thinking, auth_mode: provider.auth_mode, models: provider.models,
    connection_id: model.selected_connection_ids?.[provider.provider_id],
  }));
  const selectedConnectionId = draft ? "" : model.selected_connection_ids?.[provider.provider_id] ?? "";
  const connectionUpdatedAt = selectedConnectionId ? model.connection_updated_at?.[selectedConnectionId] ?? "" : "";
  return `<div class="model-provider-detail" data-model-detail="${id}" data-model-updated="${draft ? "" : p.escape(provider.updated_at)}" data-model-connection-updated="${p.escape(connectionUpdatedAt)}" data-model-restore="${restore}"${draft ? " data-model-draft" : hasCredential ? " data-model-saved" : ""}>
    <header class="model-provider-detail-head">
      ${providerMark(draft ? template?.template_id : model.provider_template_ids?.[provider.provider_id], p.icon(askFormat ? "tune" : askAddress ? "code" : "package"))}
      <h2>${askFormat ? uiText("workbench.settings-models.manual") : p.escape(provider.display_name)}</h2>
      ${draft ? "" : renderProviderStatus(health)}
      ${renderSwitch({ label: uiText.text("workbench.settings-models.enable-provider"), checked: provider.enabled, attrs: { "data-model-provider-enabled": provider.provider_id } })}
      ${draft ? "" : renderButton({ variant: "ghost", icon: "trash", label: uiText.text("workbench.settings-models.remove-provider"), attrs: { "data-model-provider-remove": provider.provider_id } })}
    </header>
    ${draft ? renderDraftNote(template, p) : renderFacts(provider, health, model)}
    ${health?.status === "credential-unavailable" ? `<p class="mw-alert mw-alert--danger" role="alert">${p.escape(health.detail)}</p>` : ""}
    ${renderSettingsSection({ className: "model-form", body: `
      ${askFormat ? name : ""}
      ${askAddress ? renderAddressField(provider, p, uiText.text("workbench.settings-models.find-base-url-services-documentation-stop-domain-version")) : ""}
      ${askFormat ? renderFormatField(provider, p) : ""}
      ${askFormat ? noKey : ""}
      ${renderCredentialField(provider, hasCredential, model)}
      ${renderModelList(provider, p, draft, template?.template_id)}
      ${renderCollapsible({ summary: uiText.text("workbench.settings-models.advanced"), body: advanced, className: "model-advanced" })}` })}
    <div class="mw-alert mw-alert--warning" role="status" data-model-limited hidden><strong>${uiText("workbench.settings-models.name-says-too-many-requests-out-credit", { name: provider.display_name })}</strong><p></p>${renderButton({ label: uiText.text("workbench.settings-models.check-now"), variant: "secondary", size: "sm", attrs: { "data-model-recheck": "" } })}</div>
    <footer class="model-settings-actions model-save-bar">
      ${draft ? `<div data-model-check-progress hidden>${renderConnectionProgress({ steps: keySteps(provider.auth_mode === "none"), at: 0, state: "running" }, p.readText)}</div>` : ""}
      <div class="model-save-buttons">
      ${renderButton({ variant: "ghost", label: draft ? uiText.text("common.control.cancel") : uiText.text("workbench.settings-models.discard-unsaved-changes"), attrs: { "data-model-discard": "" } })}
      ${renderButton({ label: uiText.text("workbench.settings-models.save-check"), variant: "secondary", attrs: { "data-model-save-check": "" } })}
      ${renderButton({ label: uiText.text("common.control.save"), variant: "primary", key: "↵", attrs: { "data-model-save": "" } })}
      </div>
    </footer>
  </div>`;
}

function renderAddressField(provider: ModelProviderRecord, p: ModelSettingsPrimitives, note: string): string {
  return `<div class="model-field">
      <label for="model-base-url">${uiText("workbench.settings-models.address-base-url")}</label>
      <input class="mw-input" id="model-base-url" type="url" inputmode="url" spellcheck="false" placeholder="https://"
        value="${p.escape(provider.base_url)}" data-model-base-url="${p.escape(provider.provider_id)}">
      <p class="model-field-note">${note}</p>
    </div>`;
}

function renderFormatField(provider: ModelProviderRecord, p: ModelSettingsPrimitives): string {
  const formats = API_FORMATS.map((format) => `<option value="${format.value}"${format.value === provider.api_format ? " selected" : ""}>${p.escape(format.label)}</option>`).join("");
  return `<div class="model-field">
      <label for="model-api-format">${uiText("workbench.settings-models.api-format")}</label>
      <select class="mw-select" id="model-api-format" data-model-api-format="${p.escape(provider.provider_id)}">${formats}</select>
    </div>`;
}

/** A new provider starts from a template or from nothing; what the template cannot know is named, not guessed. */
function renderDraftNote(template: ModelTemplateChoice | null | undefined, p: ModelSettingsPrimitives): string {
  if (!template) return `<p class="model-field-note model-instruction">${uiText("workbench.settings-models.manual-hint")}</p>`;
  const name = template.display_name;
  const note = template.no_key ? uiText.text("workbench.settings-models.name-runs-computer-still-needed-model-id", { name })
    : !template.fills_base_url ? uiText.text("workbench.settings-models.name-format-chosen-still-needed-base-url-api", { name })
    : !template.fills_model ? uiText.text("workbench.settings-models.name-address-format-filled-still-needed-api-key", { name })
    : uiText.text("workbench.settings-models.name-address-format-model-filled-still-needed-api", { name });
  return `<p class="model-field-note model-instruction">${p.escape(note)}</p>`;
}

/** A check's time as month-day and hour:minute in the Host's clock (the page and the Host are the same machine). */
function checkTime(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.valueOf())) return "";
  return format.date(date.toISOString(), "month-day-time");
}

/** Whether the provider answers, from its health and its last real check: never verified, verified, or why not, with when. */
function reachability(health: ModelProviderHealth | undefined, _p: ModelSettingsPrimitives): string {
  const mark = (label: string, state: StateRingState, tone: MwStatusTone) => renderStatusMark({ label, state, tone, plain: true });
  if (!health || health.status === "disabled") return mark(uiText.text("workbench.settings-models.switched-off"), "disabled", "quiet");
  if (health.status === "needs-credential") return mark(uiText.text("workbench.settings-models.no-key-yet"), "reauth", "attention");
  if (health.status === "credential-unavailable") return mark(uiText.text("workbench.settings-models.cant-read-key"), "unavailable", "blocked");
  const last: ModelProviderCheck | undefined = health.last_check;
  if (!last) return mark(uiText.text("workbench.settings-models.unchecked"), "idle", "quiet");
  const time = checkTime(last.at);
  if (last.outcome === "connected") return last.current ? mark(uiText.text("workbench.settings-models.reachable-checked-time", { time }), "connected", "done")
    : mark(uiText.text("workbench.settings-models.not-checked-since-change-reachable-time", { time }), "idle", "quiet");
  const [words, state, tone] = CHECK_FAILURES[last.code ?? ""] ?? [() => uiText.text("workbench.settings-models.check-incomplete"), "failed", "attention"] as const;
  const retry = last.retry_at ? ` · ${uiText.text("workbench.settings-models.checks-again-after-time", { time: checkTime(last.retry_at) })}` : "";
  return mark(`${words()} · ${time}${retry}`, state, tone);
}

/**
 * A saved provider in four plain rows (§13.1): whose key it uses, whether it answers, what it can do, who uses it. The default
 * provider is the first one that can run, in the order listed, the order the Host resolves a run that names no model.
 */
function renderFacts(provider: ModelProviderRecord, health: ModelProviderHealth | undefined, model: ModelSettingsModel): string {
  const { primitives: p } = model;
  const row = (name: string, hint: string, control: string) => renderSettingRow({ name, hint, control });
  const connections = model.connections ?? [], keys = model.selected_connection_ids ?? {};
  const key = connections.find((connection) => connection.connection_id === keys[provider.provider_id]);
  const enabled = provider.models.filter((entry) => entry.enabled).map((entry) => entry.model_id);
  const named = listArg(enabled.slice(0, 2));
  const models = enabled.length === 0 ? uiText.text("workbench.settings-models.no-model-turned") : enabled.length <= 2 ? uiText.text("workbench.settings-models.uses-list", { list: named })
    : uiText.text("workbench.settings-models.uses-list-more-count-count", { list: named, count: enabled.length });
  const ready = (one: ModelProviderRecord) => model.health.find((entry) => entry.provider_id === one.provider_id)?.status === "ready";
  const sharing = model.providers.filter((one) => one.provider_id !== provider.provider_id && key && keys[one.provider_id] === key.connection_id).map((one) => one.display_name);
  const users = !ready(provider) ? uiText.text("workbench.settings-models.nothing-can-use-right-now")
    : model.providers.find(ready)?.provider_id === provider.provider_id ? uiText.text("workbench.settings-models.default-used-wherever-no-model-chosen") : uiText.text("workbench.settings-models.used-only-where-chosen");
  return renderCard({ className: "model-facts", body: [
    row(uiText.text("workbench.settings-models.key"), uiText.text("workbench.settings-models.encrypted-computer-neither-page-nor-assistant-sees"), `<strong>${provider.auth_mode === "none" ? uiText("workbench.settings-models.no-key-needed")
      : key ? p.escape(key.display_name) : uiText("workbench.settings-models.no-key-yet")}</strong>`),
    row(uiText.text("workbench.settings-models.reachable"), uiText.text("workbench.settings-models.verify-on-request"), reachability(health, p)),
    row(uiText.text("workbench.settings-models.what-can-do"), uiText.text("workbench.settings-models.each-call-billed-account-service"), `<span>${p.escape(models)}</span>`),
    row(uiText.text("workbench.settings-models.used"), sharing.length ? uiText.text("workbench.settings-models.same-key-also-serves-names", { names: listArg(sharing) }) : uiText.text("workbench.settings-models.changing-key-turning-off-affects-these"), `<span>${users}</span>`),
  ].join("") });
}

/** The raw facts behind the four rows, for whoever needs them: the last check as recorded, the key's connection, the ids. */
function renderDiagnostics(provider: ModelProviderRecord, health: ModelProviderHealth | undefined, model: ModelSettingsModel, p: ModelSettingsPrimitives): string {
  const last = health?.last_check;
  const lines = [
    [uiText.text("workbench.settings-models.provider-id"), provider.provider_id],
    [uiText.text("workbench.settings-models.last-check"), last ? `${last.at}  ${last.outcome}${last.code ? `  ${last.code}` : ""}${last.current ? "" : `  (${uiText.text("workbench.settings-models.changed-since")})`}` : "—"],
    ...(last?.retry_at ? [[uiText.text("workbench.settings-models.wait-until"), last.retry_at]] : []),
    [uiText.text("workbench.settings-models.key-connection"), model.selected_connection_ids?.[provider.provider_id] || "—"],
  ];
  return `<div class="model-field"><span class="model-field-label">${uiText("workbench.settings-models.diagnostics")}</span><pre class="model-diagnostics">${lines.map(([label, value]) => `${p.escape(label)}  ${p.escape(value)}`).join("\n")}</pre></div>`;
}

/**
 * The prompt cache field.
 *
 * On a format with no breakpoint we can set, "要求缓存支持" is not offered at all —
 * rather than offered and refused on save. An option that exists but can never
 * be chosen teaches the user nothing; its absence plus one sentence does.
 */
function renderPromptCacheField(
  provider: ModelProviderRecord,
  p: ModelSettingsPrimitives,
): string {
  const controllable = promptCacheIsClientControlled(provider.api_format);
  const current = provider.prompt_cache ?? DEFAULT_PROMPT_CACHE_MODE;
  const options = PROMPT_CACHE_MODES
    .filter((mode) => controllable || mode.value !== "required")
    .map((mode) => `<option value="${mode.value}"${mode.value === current ? " selected" : ""}>${p.escape(mode.label)}</option>`)
    .join("");
  const note = controllable
    ? uiText.text("workbench.settings-models.requesting-cache-does-not-guarantee-hit-provider-reported")
    : uiText.text("workbench.settings-models.provider-manages-prefix-caching-format-required-cache-mode");
  return `<div class="model-field">
      <label for="model-prompt-cache">${uiText("workbench.settings-models.prompt-cache")}</label>
      <select class="mw-select" id="model-prompt-cache" data-model-prompt-cache="${p.escape(provider.provider_id)}">${options}</select>
      <p class="model-field-note">${p.escape(note)}</p>
    </div>`;
}

/**
 * Whether the model thinks before answering. It costs more tokens and time, so it is off until the user turns it on: adaptive (the
 * model decides how much) or within a budget the person sets (BLIND-19). The budget box starts from a suggestion, not a limit; the
 * protocol's own floor is the model runtime's to meet. A format with no thinking field shows why instead of an option that could
 * never be saved.
 */
/** Where the budget box starts when thinking within a budget is first chosen: a suggestion the person changes, not a limit. */
const SUGGESTED_THINKING_BUDGET = 8_192;

function renderThinkingField(provider: ModelProviderRecord, p: ModelSettingsPrimitives): string {
  const current: ModelThinkingMode = provider.thinking ?? "off";
  if (!TEXT_MODEL_API_FORMATS.includes(provider.api_format)) return `<div class="model-field">
      <label for="model-thinking">${uiText("workbench.settings-models.thinking")}</label>
      <select class="mw-select" id="model-thinking" data-model-thinking="${p.escape(provider.provider_id)}" disabled><option value="off" selected>${p.escape(uiText.text("common.control.close"))}</option></select>
      <p class="model-field-note">${p.escape(uiText.text("workbench.settings-models.format-has-no-thinking-level-turn"))}</p>
    </div>`;
  const chosen = typeof current === "object" ? "budget" : current;
  const options = ([["off", uiText.text("common.control.close")], ["adaptive", uiText.text("workbench.settings-models.thinking-adaptive")], ["budget", uiText.text("workbench.settings-models.thinking-budget")]] as const)
    .map(([value, label]) => `<option value="${value}"${value === chosen ? " selected" : ""}>${p.escape(label)}</option>`).join("");
  const tokens = typeof current === "object" ? current.budget_tokens : SUGGESTED_THINKING_BUDGET;
  return `<div class="model-field">
      <label for="model-thinking">${uiText("workbench.settings-models.thinking")}</label>
      <select class="mw-select" id="model-thinking" data-model-thinking="${p.escape(provider.provider_id)}">${options}</select>
      <p class="model-field-note">${p.escape(uiText.text("workbench.settings-models.when-model-thinks-before-answering-usage-waiting-time"))}</p>
    </div>
    <div class="model-field" data-model-thinking-budget-field${chosen === "budget" ? "" : " hidden"}>
      <label for="model-thinking-budget">${uiText("workbench.settings-models.thinking-budget-tokens")}</label>
      <input class="mw-input" id="model-thinking-budget" type="number" inputmode="numeric" min="1" step="1" value="${tokens}" data-model-thinking-budget>
      <p class="model-field-note">${p.escape(uiText.text("workbench.settings-models.thinking-budget-note"))}</p>
    </div>`;
}

/**
 * The one key the default path asks for (§13.1), said where to get it; a saved connection can stand in for it. Changing the key
 * of a saved provider takes effect on save. Only the explicit check-and-save action checks the new key first. A key is
 * never rendered back.
 */
function renderCredentialField(provider: ModelProviderRecord, hasCredential: boolean, model: ModelSettingsModel): string {
  const { primitives: p } = model;
  const connections = model.connections ?? [], selectedId = model.selected_connection_ids?.[provider.provider_id];
  const usable = connections.filter((row) => row.service_id === "model-api" && (row.state === "connected" || row.connection_id === selectedId));
  const missing = selectedId && !connections.some(row => row.service_id === "model-api" && row.connection_id === selectedId);
  const replacing = hasCredential || Boolean(selectedId);
  const where = model.key_hint ?? uiText.text("workbench.settings-models.find-api-key-services-console");
  // A model served on this machine is reached without a key (D-30): the switch hides the key and nothing is sent or stored.
  const keyless = provider.auth_mode === "none";
  const keyField = `<div class="model-field" data-model-key-field${selectedId ? " hidden" : ""}>
      <label for="model-api-key">${replacing ? uiText("workbench.settings-models.new-api-key") : uiText("workbench.settings-models.name-api-key", { name: provider.display_name })}</label>
      <input class="mw-input" id="model-api-key" type="password" autocomplete="off" spellcheck="false" placeholder="sk-…" aria-describedby="model-key-tip" data-model-api-key>
      <p class="model-field-note" id="model-key-tip">${replacing ? uiText("workbench.settings-models.replacement-key-hint") : uiText("workbench.settings-models.encrypted-computer-never-shown-again-after-saving", { where })}</p>
    </div>`;
  if (!usable.length && !missing) return `<div data-model-key-area${keyless ? " hidden" : ""}>${keyField}</div>`;
  return `<div data-model-key-area${keyless ? " hidden" : ""}><div class="model-field"><label for="model-connection">${uiText("workbench.settings-models.which-key")}</label>
    <select class="mw-select" id="model-connection" data-model-connection>
      <option value="">${uiText(replacing ? "workbench.settings-models.use-new-key" : "workbench.settings-models.enter-new-key")}</option>
      ${usable.map((row) => `<option value="${p.escape(row.connection_id)}"${row.connection_id === selectedId ? " selected" : ""}${row.state !== "connected" ? " disabled" : ""}${model.connection_updated_at?.[row.connection_id] ? ` data-connection-updated="${p.escape(model.connection_updated_at[row.connection_id])}"` : ""}>${p.escape(row.display_name)}${row.state !== "connected" ? ` · ${uiText.text("workbench.settings-models.connection-unavailable")}` : ""}</option>`).join("")}
      ${missing ? `<option value="${p.escape(selectedId)}" selected disabled>${uiText("workbench.settings-models.previous-connection-unavailable-choose-another")}</option>` : ""}
    </select><a class="mw-btn mw-btn--link" href="/settings/connectors?connector=model-api">${uiText("workbench.settings-models.manage-keys-service-connections")}</a>
  </div>
    ${keyField}</div>`;
}

function renderModelList(provider: ModelProviderRecord, p: ModelSettingsPrimitives, draft: boolean, template?: string): string {
  const empty = { model_id: "", enabled: true };
  // The Host supplies a blank row for templates that need an ID. Manual setup can legitimately save no models.
  const rows = provider.models.map((model) => renderModelRow(provider.provider_id, model, p, draft, template)).join("");
  return `<section class="model-list" aria-label="${uiText("workbench.settings-models.models-2")}">
    <h3>${draft ? uiText("workbench.settings-models.model-id") : uiText("workbench.settings-models.models-2")}</h3>
    <div class="model-list-body">
      <div data-model-rows>${rows}</div>
      <p class="model-field-hint">${uiText("workbench.settings-models.no-models-added-yet")}</p>
      <div class="model-list-actions">
        ${renderButton({ variant: "link", icon: "plus", label: uiText.text("workbench.settings-models.add-model"), attrs: { "data-model-add": provider.provider_id } })}
        ${renderButton({ variant: "link", icon: "download", label: uiText.text("workbench.settings-models.fetch-models"), attrs: { "data-model-fetch": provider.provider_id } })}
      </div>
      ${renderModelPicker(provider.provider_id, p)}
    </div>
    <template data-model-row-template>${renderModelRow(provider.provider_id, empty, p, draft)}</template>
  </section>`;
}

/**
 * The models the service offers, fetched on request with the Base URL, format and key on the form (§13.2): typing filters,
 * choosing one adds it as a row (or fills the empty one). Typing a name into a row by hand still works; nothing here is saved
 * until the form is.
 */
function renderModelPicker(providerId: string, p: ModelSettingsPrimitives): string {
  const label = `model-picker-label-${providerId}`;
  return `<div class="model-field model-picker" data-model-picker hidden>
    <p class="model-field-note" id="${p.escape(label)}" data-model-picker-note>${uiText("workbench.settings-models.pick-one-add-can-keep-picking-anything-not")}</p>
    ${renderCombobox({ labelledBy: label, placeholder: uiText.text("workbench.settings-models.filter-models"), items: "", attrs: { "data-model-picker-box": "" } })}
  </div>`;
}

function renderModelRow(providerId: string, model: ModelRecord, p: ModelSettingsPrimitives, draft: boolean, template?: string): string {
  const parameters = `
    <label class="model-row-flag">${uiText("workbench.settings-models.max-window")}<input class="mw-input model-row-number" data-model-window value="${model.context_tokens === undefined ? "" : p.escape(formatContext(model.context_tokens))}" placeholder="${formatContext(ASSUMED_MODEL_WINDOW_TOKENS)}" autocomplete="off" spellcheck="false"></label>
    <label class="model-row-flag">${uiText("workbench.settings-models.max-output")}<input class="mw-input model-row-number" data-model-max-output value="${model.max_output_tokens === undefined ? "" : p.escape(formatContext(model.max_output_tokens))}" placeholder="${uiText("workbench.settings-models.max-output-automatic")}" autocomplete="off" spellcheck="false"></label>
    <label class="model-row-flag">${uiText("workbench.settings-models.compaction-rate")}<input class="mw-input model-row-number" type="number" min="${COMPACT_AT_PERCENT.minimum}" max="${COMPACT_AT_PERCENT.maximum}" step="1" data-model-compact value="${model.compact_at_percent ?? ""}" placeholder="${uiText("workbench.settings-models.compaction-rate-automatic")}">%</label>
    <label class="model-row-flag">${uiText("workbench.settings-models.image-input")}<select class="mw-select" data-model-vision>
      <option value="">${uiText("workbench.settings-models.vision-unsure")}</option>
      <option value="true"${model.vision === true ? " selected" : ""}>${uiText("workbench.settings-models.can-read-images")}</option>
      <option value="false"${model.vision === false ? " selected" : ""}>${uiText("workbench.settings-models.cannot-read-images")}</option>
    </select></label>
    <label class="model-row-flag" title="${uiText("workbench.settings-models.tick-only-when-model-accepts-reasoning-effort-quick")}"><input type="checkbox" data-model-effort${model.reasoning_effort === true ? " checked" : ""}>${uiText("workbench.settings-models.reasoning-effort")}</label>`;
  const options = uiText.text("workbench.settings-models.model-options");
  const actions = [
    renderButton({ variant: "ghost", icon: "link", iconOnly: !draft, label: uiText.text("workbench.settings-models.test-model"),
      attrs: { "data-model-test": model.model_id, title: uiText.text("workbench.settings-models.test-model") } }),
    renderButton({ variant: "ghost", icon: "trash", iconOnly: !draft, label: uiText.text("workbench.settings-models.remove-model"),
      attrs: { "data-model-remove": model.model_id, title: uiText.text("workbench.settings-models.remove-model") } }),
  ].join("");
  return `<div class="model-row" data-model-row="${p.escape(model.model_id)}" data-model-record="${p.escape(JSON.stringify(model))}">
    <input class="mw-input model-row-id" data-model-id value="${p.escape(model.model_id)}" aria-label="${uiText("workbench.settings-models.model-id")}" placeholder="${uiText("workbench.settings-models.model-id")}">
    ${model.vision === true ? `<span class="model-badge">${uiText("workbench.settings-models.vision")}</span>` : ""}
    ${renderButton({ variant: "ghost", icon: "tune", label: options,
      attrs: { "data-model-options-toggle": "", "aria-expanded": "false", title: options } })}
    ${draft ? "" : actions}
    ${renderSwitch({ checked: model.enabled, attrs: { "data-model-enabled": `${providerId}:${model.model_id}`, "aria-label": uiText.text("workbench.settings-models.enable-model") } })}
    <div class="model-options" hidden>
      <div class="model-parameters">${parameters}</div>
      <p class="model-field-note">${uiText("workbench.settings-models.window-note", { tokens: formatContext(ASSUMED_MODEL_WINDOW_TOKENS) })}</p>
      ${draft ? `<div class="model-row-actions">${actions}</div>` : ""}
      ${renderPriceEditor(model.price, template)}
    </div>
  </div>`;
}

/** A window as the person reads and types it: 1M, 256K, or the plain number when the short form would not say it exactly. */
export function formatContext(tokens: number): string {
  if (tokens % 10_000 === 0 && tokens >= 1_000_000) return `${tokens / 1_000_000}M`;
  if (tokens % 100 === 0 && tokens >= 1_000) return `${tokens / 1_000}K`;
  return String(tokens);
}
