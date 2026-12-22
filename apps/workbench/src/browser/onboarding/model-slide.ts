import type { ModelProviderRecord } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { ModelTemplateChoice } from "../../settings-models.js";
import { barStatus, choice, esc, note, primary, primaryText, question, secondary, stageHead, type Steps } from "./parts.js";
import type { Render, Step } from "./state.js";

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
interface ModelSlideState {
  active: boolean;
  opening: boolean;
  saving: boolean;
  checking: boolean;
  turn: number;
  data: Setup | null;
  templateId: string | null;
  draft: Setup["draft"] | null;
  failure: { error: unknown } | null;
  statusText: string;
  typed: { key: string; modelId: string; base: string };
}

const templateOf = (st: ModelSlideState, id: string | null) => (st.data?.templates || []).find((item) => item.template_id === id) || null;

const loadModelSetup = (template: string | null) =>
  molisWorkRequest<Setup>("/api/settings/models?setup=1" + (template ? "&template=" + encodeURIComponent(template) : ""), {
    fallback: globalThis.t.text("workbench.onboarding-model-slide.cannot-load-model-settings"),
  });

function rememberTyped(st: ModelSlideState) {
  const key = document.querySelector<HTMLInputElement>("[data-ob-key]");
  const model = document.querySelector<HTMLInputElement>("[data-ob-model-id]");
  const base = document.querySelector<HTMLInputElement>("[data-ob-base]");
  if (key) st.typed.key = key.value;
  if (model) st.typed.modelId = model.value;
  if (base) st.typed.base = base.value;
}

function restoreTyped(st: ModelSlideState) {
  const key = document.querySelector<HTMLInputElement>("[data-ob-key]");
  const model = document.querySelector<HTMLInputElement>("[data-ob-model-id]");
  const base = document.querySelector<HTMLInputElement>("[data-ob-base]");
  if (key) key.value = st.typed.key;
  if (model) model.value = st.typed.modelId;
  if (base) base.value = st.typed.base;
}

function renderModelField(id: string, label: string, extra: string, hint?: string) {
  return (
    '<div class="ob-cfg-block"><label class="ob-label" for="' +
    id +
    '">' +
    label +
    '</label><input class="mw-input" id="' +
    id +
    '" data-ob-model-field ' +
    extra +
    ' autocomplete="off" spellcheck="false">' +
    (hint ? '<p class="ob-quiet">' + hint + "</p>" : "") +
    "</div>"
  );
}

function renderModelRight(host: ModelHost, st: ModelSlideState) {
  const problem = host.problem();
  const problemLine = problem ? '<p class="ob-error" role="alert">' + esc(problem) + "</p>" : "";
  if (!st.data)
    return (
      stageHead(globalThis.t.text("workbench.onboarding-model-slide.common-providers"), "") +
      note(globalThis.t.text("workbench.onboarding-model-slide.preparing"), "clock") +
      problemLine
    );
  const templates = st.data.templates || [];
  const chosen = templateOf(st, st.templateId);
  const choices =
    '<div class="mw-choice-group" role="group" aria-label="' +
    globalThis.t.text("workbench.onboarding-model-slide.common-providers") +
    '">' +
    templates
      .map((item) =>
        choice({
          label: item.display_name,
          selected: item.template_id === st.templateId,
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
  const form = !st.draft
    ? ""
    : '<div class="ob-model-form">' +
      (chosen && !chosen.fills_base_url
        ? renderModelField("ob-model-base", globalThis.t.text("workbench.onboarding-model-slide.base-url"), 'type="url" inputmode="url" data-ob-base')
        : "") +
      (chosen && !chosen.fills_model
        ? renderModelField("ob-model-id", globalThis.t.text("workbench.onboarding-model-slide.model-id"), "data-ob-model-id")
        : "") +
      (chosen?.no_key
        ? ""
        : renderModelField(
            "ob-model-key",
            globalThis.t.text("workbench.onboarding-model-slide.api-key"),
            'type="password" data-ob-key',
            globalThis.t.text("workbench.onboarding-model-slide.stored-only-computer-not-shown-again-after-saving"),
          )) +
      (st.draft.provider.models[0]?.price ? note(globalThis.t.text("workbench.model-price.onboarding"), "key") : "") +
      (st.statusText ? '<p class="ob-quiet" role="status">' + esc(st.statusText) + "</p>" : "") +
      (st.failure ? '<p data-ob-model-failure class="ob-error" role="alert"></p>' : "") +
      "</div>";
  const connected = host.modelLabel();
  const lead = st.draft
    ? missing
    : connected
      ? globalThis.t.text("workbench.onboarding-model-slide.connected-text-select-goes")
      : globalThis.t.text("workbench.onboarding-model-slide.pick-common-provider-its-address-format-filled-add");
  return (
    stageHead(globalThis.t.text("workbench.onboarding-model-slide.common-providers"), esc(connected)) +
    note(lead, st.draft ? "key" : connected ? "check" : "key") +
    problemLine +
    (st.failure && !st.draft ? '<p data-ob-model-failure class="ob-error" role="alert"></p>' : "") +
    choices +
    form +
    host.staleSummaryHtml()
  );
}

function renderModelView(host: ModelHost, st: ModelSlideState, { exitButton, stepsBar }: Steps): Step {
  const offer = host.startOffer();
  const disabled = offer.disabled || st.saving;
  const proceed = primaryText(
    globalThis.t.text(offer.aiAvailable ? "workbench.context-onboarding.start-organizing" : "workbench.context-onboarding.start-with-materials"),
    "start",
    { disabled },
  );
  const startSecondary = offer.aiAvailable
    ? secondary("workbench.context-onboarding.start-organizing", "start", { disabled })
    : secondary("workbench.context-onboarding.start-with-materials", "start", { disabled });
  return {
    kind: "onboard",
    view: "model",
    step: "model",
    left:
      question(
        globalThis.t.text("workbench.onboarding-model-slide.connect-text-model"),
        globalThis.t.text("workbench.onboarding-model-slide.originals-kept-device-connect-write-summary-later"),
      ) + host.scopeDeltaHtml(),
    right: renderModelRight(host, st),
    modelFailure: st.failure,
    bar: {
      start: exitButton() + stepsBar("model"),
      center: barStatus({
        glyph: "key",
        title: globalThis.t.text("workbench.onboarding-model-slide.text-model"),
        caption: globalThis.t.text(
          st.saving
            ? st.checking
              ? "workbench.onboarding-model-slide.checking-connection"
              : "workbench.onboarding-model-slide.saving"
            : "workbench.onboarding-model-slide.originals-kept-device-connect-write-summary-later",
        ),
      }),
      end: st.draft
        ? secondary("common.control.back", "model-back", { icon: "back" }) +
          startSecondary +
          secondary("workbench.onboarding-model-slide.test-connection", "model-test", { disabled: st.saving }) +
          primary("workbench.onboarding-model-slide.save-configuration", "model-save", { disabled: st.saving })
        : secondary("common.control.back", "model-back", { icon: "back" }) + proceed,
    },
  };
}

async function saveModelConfig(host: ModelHost, st: ModelSlideState, action: string, paint: Render) {
  if (!st.draft || st.saving) return;
  rememberTyped(st);
  const provider = st.draft.provider;
  const mine = ++st.turn;
  // 「保存配置」 saves at once (BLIND-16); 「测试连接」 asks the model first and keeps the setup only when it answers, so a failed test
  // leaves nothing saved and what was typed still here.
  st.checking = action === "model-test";
  st.saving = true;
  st.failure = null;
  st.statusText = globalThis.t.text(
    st.checking ? "workbench.onboarding-model-slide.checking-connection" : "workbench.onboarding-model-slide.saving",
  );
  paint();
  try {
    const modelId = (
      document.querySelector<HTMLInputElement>("[data-ob-model-id]") ? st.typed.modelId : provider.models[0]?.model_id || ""
    ).trim();
    const base = (document.querySelector<HTMLInputElement>("[data-ob-base]") ? st.typed.base : provider.base_url).trim();
    await molisWorkRequest("/api/settings/models/" + encodeURIComponent(provider.provider_id), {
      method: "POST",
      fallback: globalThis.t.text("workbench.onboarding-model-slide.model-settings-operation-failed"),
      body: {
        // Cache and thinking are the template's, or the defaults (D-53).
        check_connection: st.checking,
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
          ...("thinking_off" in row && row.thinking_off && row.model_id === modelId ? { thinking_off: true } : {}),
        })),
        connection_id: "",
        ...(st.typed.key.trim() ? { api_key: st.typed.key.trim() } : {}),
      },
    });
    if (mine !== st.turn) return;
    st.saving = false;
    st.active = false;
    st.typed.key = "";
    st.statusText = "";
    st.draft = null;
    st.templateId = null;
    await host.reload();
    host.render();
  } catch (error) {
    if (mine !== st.turn) return;
    st.saving = false;
    st.failure = { error };
    st.statusText = "";
    const chosen = templateOf(st, st.templateId);
    paint(chosen?.no_key ? undefined : "ob-model-key");
  }
}

async function pickModelTemplate(st: ModelSlideState, id: string, paint: Render) {
  // Pressing the service that is already chosen is not a change: what was typed for it stays.
  if (!st.active || st.saving || st.opening || (st.draft && id === st.templateId)) return;
  rememberTyped(st);
  const mine = ++st.turn;
  st.opening = true;
  st.failure = null;
  try {
    const next = await loadModelSetup(id);
    if (mine !== st.turn) return;
    st.draft = next.draft || null;
    st.templateId = st.draft ? id : null;
    if (!st.draft) st.failure = { error: new Error(globalThis.t.text("workbench.onboarding-model-slide.cannot-load-model-settings")) };
    else {
      st.typed.key = "";
      st.typed.modelId = "";
      st.typed.base = "";
    }
  } catch (error) {
    if (mine !== st.turn) return;
    st.failure = { error };
  } finally {
    st.opening = false;
  }
  const chosen = templateOf(st, st.templateId);
  const focusId = !st.draft
    ? undefined
    : !chosen?.fills_base_url
      ? "ob-model-base"
      : !chosen?.fills_model
        ? "ob-model-id"
        : !chosen?.no_key
          ? "ob-model-key"
          : undefined;
  if (mine === st.turn) paint(focusId, "right");
}

function bindModelSlideKeys(st: ModelSlideState, act: (action: string) => Promise<void>) {
  document.addEventListener("keydown", (event) => {
    if (!st.active) return;
    if (event.key === "Escape") {
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
      event.preventDefault();
      void act("model-back");
    } else if (event.key === "Enter" && (event.target as Element)?.matches?.("[data-ob-model-field]") && !event.isComposing) {
      event.preventDefault();
      document.querySelector<HTMLButtonElement>('[data-action="model-save"]:not(:disabled)')?.click();
    }
  });
}

/**
 * The journey's text-model step (specs/archive/onboarding-model-link). It reads and saves through the model settings capability
 * (`/api/settings/models?setup=1` and the same save). The screen is a journey step: the question on the left, this
 * step's own content on the right. The settings document is not drawn here.
 */
export function createModelSlide(host: ModelHost, stepsApi: Steps) {
  const st: ModelSlideState = {
    active: false,
    opening: false,
    saving: false,
    checking: false,
    turn: 0,
    data: null,
    templateId: null,
    draft: null,
    failure: null,
    statusText: "",
    typed: { key: "", modelId: "", base: "" },
  };
  const paint: Render = (focus, part) => {
    host.render(focus, part);
    restoreTyped(st);
  };
  const modelSlide = {
    get active() {
      return st.active;
    },
    bindKeys: () => bindModelSlideKeys(st, (action) => modelSlide.act(action)),
    ensure() {
      if (st.opening) return;
      if (st.data) {
        st.active = true;
        return;
      }
      void this.act("model");
    },
    close() {
      st.turn += 1;
      st.active = false;
      st.opening = false;
      st.saving = false;
    },
    view: () => renderModelView(host, st, stepsApi),
    async act(action: string) {
      if (action === "model") {
        host.showModel();
        if (st.opening) return;
        if (st.data) {
          st.active = true;
          host.render();
          return;
        }
        st.opening = true;
        const mine = ++st.turn;
        try {
          st.data = await loadModelSetup(null);
          if (mine !== st.turn) return;
          st.templateId = null;
          st.draft = null;
          st.failure = null;
          st.statusText = "";
          st.typed = { key: "", modelId: "", base: "" };
          st.active = true;
        } catch (error) {
          if (mine !== st.turn) return;
          st.data = { templates: [] };
          st.draft = null;
          st.templateId = null;
          st.failure = { error };
          st.active = true;
        } finally {
          st.opening = false;
        }
        if (mine === st.turn) host.render();
        return;
      }
      if (action === "model-back") {
        st.turn += 1;
        st.active = false;
        st.saving = false;
        host.reviewFiles();
        await host.reload();
        host.render();
        return;
      }
      if (action === "model-save" || action === "model-test") await saveModelConfig(host, st, action, paint);
    },
    pick: (id: string) => pickModelTemplate(st, id, paint),
  };
  return modelSlide;
}
export type ModelSlide = ReturnType<typeof createModelSlide>;
