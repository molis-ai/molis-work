import type { ModelProviderRecord } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { ModelTemplateChoice } from "../../settings-models.js";
import { barStatus, choice, esc, note, primary, question, secondary, stageHead, type Steps } from "./parts.js";
import type { Render, Step } from "./types.js";

interface Setup {
  templates: ModelTemplateChoice[];
  draft?: { provider: ModelProviderRecord };
}
interface ModelHost {
  render: Render;
  reload(): Promise<void>;
  modelLabel(): string;
  scopeDeltaHtml(): string;
  staleSummaryHtml(): string;
  reviewFiles(): void;
  showModel(): void;
  problem(): string;
  startOffer(): { aiAvailable: boolean; disabled: boolean };
}

/**
 * The journey's text-model step (specs/archive/onboarding-model-link). It reads and saves through the model settings capability
 * (`/api/settings/models?setup=1` and the same save). The screen is a journey step: the question on the left, this
 * step's own content on the right. The settings document is not drawn here.
 */
export function createModelSlide(host: ModelHost, { exitButton, stepsBar }: Steps) {
  let active = false,
    opening = false,
    saving = false,
    checking = false,
    turn = 0;
  let data: Setup | null = null,
    templateId: string | null = null,
    draft: Setup["draft"] | null = null,
    failure: { error: unknown } | null = null,
    statusText = "";
  const typed = { key: "", modelId: "", base: "" };
  const templateOf = (id: string | null) => (data?.templates || []).find((item) => item.template_id === id) || null;
  const remember = () => {
    const key = document.querySelector<HTMLInputElement>("[data-ob-key]");
    const model = document.querySelector<HTMLInputElement>("[data-ob-model-id]");
    const base = document.querySelector<HTMLInputElement>("[data-ob-base]");
    if (key) typed.key = key.value;
    if (model) typed.modelId = model.value;
    if (base) typed.base = base.value;
  };
  const restore = () => {
    const key = document.querySelector<HTMLInputElement>("[data-ob-key]");
    const model = document.querySelector<HTMLInputElement>("[data-ob-model-id]");
    const base = document.querySelector<HTMLInputElement>("[data-ob-base]");
    if (key) key.value = typed.key;
    if (model) model.value = typed.modelId;
    if (base) base.value = typed.base;
  };
  const field = (id: string, label: string, extra: string, hint?: string) =>
    '<div class="ob-cfg-block"><label class="ob-label" for="' +
    id +
    '">' +
    globalThis.t.text(label) +
    '</label><input class="mw-input" id="' +
    id +
    '" data-ob-model-field ' +
    extra +
    ' autocomplete="off" spellcheck="false">' +
    (hint ? '<p class="ob-quiet">' + globalThis.t.text(hint) + "</p>" : "") +
    "</div>";
  const right = () => {
    const problem = host.problem();
    const problemLine = problem ? '<p class="ob-error" role="alert">' + esc(problem) + "</p>" : "";
    if (!data)
      return (
        stageHead(globalThis.t.text("workbench.onboarding-model-slide.common-providers"), "") +
        note(globalThis.t.text("workbench.onboarding-model-slide.preparing"), "clock") +
        problemLine
      );
    const templates = data.templates || [];
    const chosen = templateOf(templateId);
    const choices =
      '<div class="mw-choice-group" role="group" aria-label="' +
      globalThis.t.text("workbench.onboarding-model-slide.common-providers") +
      '">' +
      templates
        .map((item) =>
          choice({
            label: item.display_name,
            selected: item.template_id === templateId,
            attrs: { "data-ob-template": item.template_id },
          }),
        )
        .join("") +
      "</div>";
    const missing = !chosen
      ? ""
      : chosen.no_key
        ? globalThis.t.text("workbench.onboarding-model-slide.name-runs-on-computer-no-key-needed", { name: chosen.display_name })
        : !chosen.fills_base_url
          ? globalThis.t.text("workbench.onboarding-model-slide.name-format-chosen-still-needed-base-url-api", { name: chosen.display_name })
          : !chosen.fills_model
            ? globalThis.t.text("workbench.onboarding-model-slide.name-address-format-filled-still-needed-api-key", {
                name: chosen.display_name,
              })
            : globalThis.t.text("workbench.onboarding-model-slide.name-address-format-model-filled-still-needed-api", {
                name: chosen.display_name,
              });
    const form = !draft
      ? ""
      : '<div class="ob-model-form">' +
        (chosen && !chosen.fills_base_url
          ? field("ob-model-base", "workbench.onboarding-model-slide.base-url", 'type="url" inputmode="url" data-ob-base')
          : "") +
        (chosen && !chosen.fills_model ? field("ob-model-id", "workbench.onboarding-model-slide.model-id", "data-ob-model-id") : "") +
        (chosen?.no_key
          ? ""
          : field(
              "ob-model-key",
              "workbench.onboarding-model-slide.api-key",
              'type="password" data-ob-key',
              "workbench.onboarding-model-slide.stored-only-computer-not-shown-again-after-saving",
            )) +
        (draft.provider.models[0]?.price ? note(globalThis.t.text("workbench.model-price.onboarding"), "key") : "") +
        (statusText ? '<p class="ob-quiet" role="status">' + esc(statusText) + "</p>" : "") +
        (failure ? '<p data-ob-model-failure class="ob-error" role="alert"></p>' : "") +
        "</div>";
    const connected = host.modelLabel();
    const lead = draft
      ? missing
      : connected
        ? globalThis.t.text("workbench.onboarding-model-slide.connected-text-select-goes")
        : globalThis.t.text("workbench.onboarding-model-slide.pick-common-provider-its-address-format-filled-add");
    return (
      stageHead(globalThis.t.text("workbench.onboarding-model-slide.common-providers"), esc(connected)) +
      note(lead, draft ? "key" : connected ? "check" : "key") +
      problemLine +
      (failure && !draft ? '<p data-ob-model-failure class="ob-error" role="alert"></p>' : "") +
      choices +
      form +
      host.staleSummaryHtml()
    );
  };
  const view = (): Step => {
    const offer = host.startOffer();
    const startLabel = offer.aiAvailable ? "workbench.context-onboarding.start-organizing" : "workbench.context-onboarding.start-with-materials";
    const proceed = primary(startLabel, "start", { disabled: offer.disabled || saving });
    return {
      kind: "onboard",
      view: "model",
      step: "model",
      left:
        question(
          globalThis.t.text("workbench.onboarding-model-slide.connect-text-model"),
          globalThis.t.text("workbench.onboarding-model-slide.originals-kept-device-connect-write-summary-later"),
        ) + host.scopeDeltaHtml(),
      right: right(),
      modelFailure: failure,
      bar: {
        start: exitButton() + stepsBar("model"),
        center: barStatus({
          glyph: "key",
          title: globalThis.t.text("workbench.onboarding-model-slide.text-model"),
          caption: globalThis.t.text(
            saving
              ? checking
                ? "workbench.onboarding-model-slide.checking-connection"
                : "workbench.onboarding-model-slide.saving"
              : "workbench.onboarding-model-slide.originals-kept-device-connect-write-summary-later",
          ),
        }),
        end: draft
          ? secondary("common.control.back", "model-back", { icon: "back" }) +
            secondary(startLabel, "start", { disabled: offer.disabled || saving }) +
            secondary("workbench.onboarding-model-slide.test-connection", "model-test", { disabled: saving }) +
            primary("workbench.onboarding-model-slide.save-configuration", "model-save", { disabled: saving })
          : secondary("common.control.back", "model-back", { icon: "back" }) + proceed,
      },
    };
  };
  const paint: Render = (focus, part) => {
    host.render(focus, part);
    restore();
  };
  const load = async (template: string | null) =>
    molisWorkRequest<Setup>("/api/settings/models?setup=1" + (template ? "&template=" + encodeURIComponent(template) : ""), {
      fallback: globalThis.t.text("workbench.onboarding-model-slide.cannot-load-model-settings"),
    });
  const modelSlide = {
    get active() {
      return active;
    },
    bindKeys,
    ensure() {
      if (opening) return;
      if (data) {
        active = true;
        return;
      }
      void this.act("model");
    },
    close() {
      turn += 1;
      active = false;
      opening = false;
      saving = false;
    },
    view,
    async act(action: string) {
      if (action === "model") {
        host.showModel();
        if (opening) return;
        if (data) {
          active = true;
          host.render();
          return;
        }
        opening = true;
        const mine = ++turn;
        try {
          data = await load(null);
          if (mine !== turn) return;
          templateId = null;
          draft = null;
          failure = null;
          statusText = "";
          typed.key = "";
          typed.modelId = "";
          typed.base = "";
          active = true;
        } catch (error) {
          if (mine !== turn) return;
          data = { templates: [] };
          draft = null;
          templateId = null;
          failure = { error };
          active = true;
        } finally {
          opening = false;
        }
        if (mine === turn) host.render();
        return;
      }
      if (action === "model-back") {
        turn += 1;
        active = false;
        saving = false;
        host.reviewFiles();
        await host.reload();
        host.render();
        return;
      }
      if ((action !== "model-save" && action !== "model-test") || !draft || saving) return;
      remember();
      const provider = draft.provider;
      const mine = ++turn;
      // 「保存配置」 saves at once (BLIND-16); 「测试连接」 asks the model first and keeps the setup only when it answers, so a failed test
      // leaves nothing saved and what was typed still here.
      checking = action === "model-test";
      saving = true;
      failure = null;
      statusText = globalThis.t.text(
        checking ? "workbench.onboarding-model-slide.checking-connection" : "workbench.onboarding-model-slide.saving",
      );
      paint();
      try {
        const modelId = (
          document.querySelector<HTMLInputElement>("[data-ob-model-id]") ? typed.modelId : provider.models[0]?.model_id || ""
        ).trim();
        const base = (document.querySelector<HTMLInputElement>("[data-ob-base]") ? typed.base : provider.base_url).trim();
        await molisWorkRequest("/api/settings/models/" + encodeURIComponent(provider.provider_id), {
          method: "POST",
          fallback: globalThis.t.text("workbench.onboarding-model-slide.model-settings-operation-failed"),
          body: {
            // Cache and thinking are the template's, or the defaults (D-53).
            check_connection: checking,
            display_name: provider.display_name,
            base_url: base,
            api_format: provider.api_format,
            enabled: true,
            ...(provider.prompt_cache ? { prompt_cache: provider.prompt_cache } : {}),
            ...(provider.thinking ? { thinking: provider.thinking } : {}),
            ...(provider.auth_mode ? { auth_mode: provider.auth_mode } : {}),
            models: (provider.models.length ? provider.models : [{ model_id: "", enabled: true }]).map((row, index) => ({
              model_id: index === 0 ? modelId : row.model_id,
              enabled: row.enabled !== false,
              ...("price" in row && row.price && row.model_id === modelId ? { price: row.price } : {}),
            })),
            connection_id: "",
            ...(typed.key.trim() ? { api_key: typed.key.trim() } : {}),
          },
        });
        if (mine !== turn) return;
        saving = false;
        active = false;
        typed.key = "";
        statusText = "";
        draft = null;
        templateId = null;
        await host.reload();
        host.render();
      } catch (error) {
        if (mine !== turn) return;
        saving = false;
        failure = { error };
        statusText = "";
        const chosen = templateOf(templateId);
        paint(chosen?.no_key ? undefined : "ob-model-key");
      }
    },
    async pick(id: string) {
      if (!active || saving || opening) return;
      remember();
      const mine = ++turn;
      opening = true;
      failure = null;
      try {
        const next = await load(id);
        if (mine !== turn) return;
        draft = next.draft || null;
        templateId = draft ? id : null;
        if (!draft) failure = { error: new Error(globalThis.t.text("workbench.onboarding-model-slide.cannot-load-model-settings")) };
        else {
          typed.key = "";
          typed.modelId = "";
          typed.base = "";
        }
      } catch (error) {
        if (mine !== turn) return;
        failure = { error };
      } finally {
        opening = false;
      }
      const chosen = templateOf(templateId);
      const focusId = !draft ? undefined : !chosen?.fills_base_url ? "ob-model-base" : !chosen?.fills_model ? "ob-model-id" : !chosen?.no_key ? "ob-model-key" : undefined;
      if (mine === turn) paint(focusId, "right");
    },
  };
  function bindKeys() {
    document.addEventListener("keydown", (event) => {
      if (!active) return;
      if (event.key === "Escape") {
        const target = event.target;
        if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
        event.preventDefault();
        void modelSlide.act("model-back");
      } else if (event.key === "Enter" && (event.target as Element)?.matches?.("[data-ob-model-field]") && !event.isComposing) {
        event.preventDefault();
        document.querySelector<HTMLButtonElement>('[data-action="model-save"]:not(:disabled)')?.click();
      }
    });
  }
  return modelSlide;
}
export type ModelSlide = ReturnType<typeof createModelSlide>;
