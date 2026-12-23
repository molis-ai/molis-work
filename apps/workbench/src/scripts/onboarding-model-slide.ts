/**
 * The journey's text-model step (specs/archive/onboarding-model-link). It reads and saves through the model settings capability
 * (`/api/settings/models?setup=1` and the same save), and fetches available models via `POST /api/settings/models/:id/models`.
 * The screen is a journey step: the question on the left, this step's own content on the right.
 */
export const ONBOARDING_MODEL_SLIDE_CLIENT = String.raw`
(() => {
  const draw = globalThis.molisWorkOnboardingDraw;
  const host = globalThis.molisWorkOnboardingModelHost;
  if (!draw || !host) return;
  const readText = draw.readText;
  const esc = draw.esc;
  const glyph = draw.glyph;
  let active = false, opening = false, saving = false, checking = false, fetching = false, turn = 0;
  let data = null, templateId = null, draft = null, errorText = '', statusText = '', fetchError = '';
  let showKey = false, editModel = false, fetchedModels = null;
  let tab = 'byok', managedModel = '';
  const typed = { key: '', modelId: '', base: '' };
  const templateOf = id => (data?.templates || []).find(item => item.template_id === id) || null;
  const managedData = () => (data && data.managed) || { signed_in: false, space_kind: 'local', active_track: 'byok', selected_model_id: 'molis/deepseek-flash', available_credits: null, billing_console_url: null, unavailable_reason: 'not_signed_in', models: [] };
  const creditAmount = value => (typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value)) ? BigInt(value) : null;
  const positiveCredits = value => { const amount = creditAmount(value); return amount !== null && amount > 0n; };
  const zeroCredits = value => { const amount = creditAmount(value); return amount !== null && amount === 0n; };
  const creditText = value => {
    const units = creditAmount(value);
    if (units === null) return null;
    const perCredit = 100000000n, whole = units / perCredit, cents = ((units % perCredit) * 100n + perCredit / 2n) / perCredit;
    return cents === 100n ? String(whole + 1n) : String(whole) + '.' + String(cents).padStart(2, '0');
  };
  const managedReady = () => { const m = managedData(); return Boolean(m.signed_in && positiveCredits(m.available_credits)); };
  const managedModels = () => {
    const m = managedData();
    if (Array.isArray(m.models) && m.models.length) return m.models;
    return [
      { model_id: 'molis/deepseek-flash', display_name: 'DeepSeek V4.1 Flash', supports_vision: true, est_credits_hint: '≈ 1.97–24.51 Credits' },
      { model_id: 'molis/deepseek-v4-pro', display_name: 'DeepSeek V4 Pro', supports_vision: false, est_credits_hint: '≈ 13.62–113.67 Credits' },
    ];
  };
  const chooseTab = () => { const m = managedData(); return (m.signed_in && positiveCredits(m.available_credits) && m.active_track !== 'byok') ? 'managed' : 'byok'; };
  const chooseManagedModel = () => {
    const m = managedData(), models = managedModels();
    const preferred = m.selected_model_id;
    if (preferred && models.some(item => item.model_id === preferred)) return preferred;
    return (models[0] && models[0].model_id) || 'molis/deepseek-flash';
  };
  const tabsHtml = () => '<div class="ob-track-tabs" role="tablist" aria-label="' + esc(readText("workbench.onboarding-model-slide.tablist-label")) + '">'
    + '<button type="button" role="tab" class="ob-track-tab' + (tab === 'managed' ? ' is-active' : '') + '" aria-selected="' + (tab === 'managed' ? 'true' : 'false') + '" data-ob-model-act="tab-managed" data-ob-track="managed">'
    + '<span class="ob-track-tab__name">' + esc(readText("workbench.onboarding-model-slide.tab-managed")) + '</span>'
    + '<span class="ob-track-tab__tag">' + esc(readText("workbench.onboarding-model-slide.tab-managed-tag")) + '</span></button>'
    + '<button type="button" role="tab" class="ob-track-tab' + (tab === 'byok' ? ' is-active' : '') + '" aria-selected="' + (tab === 'byok' ? 'true' : 'false') + '" data-ob-model-act="tab-byok" data-ob-track="byok">'
    + '<span class="ob-track-tab__name">' + esc(readText("workbench.onboarding-model-slide.tab-byok")) + '</span></button></div>';
  const managedPanel = () => {
    const m = managedData(), models = managedModels();
    if (!managedModel || !models.some(item => item.model_id === managedModel)) managedModel = chooseManagedModel();
    const ledger = readText(m.space_kind === 'team' ? "workbench.onboarding-model-slide.managed-ledger-team" : m.space_kind === 'personal' ? "workbench.onboarding-model-slide.managed-ledger-personal" : "workbench.onboarding-model-slide.managed-ledger-local");
    const formattedBalance = creditText(m.available_credits);
    const balance = formattedBalance !== null ? formattedBalance + ' Credits' : '—';
    const bill = typeof m.billing_console_url === 'string' && /^https?:\/\//.test(m.billing_console_url)
      ? ' <a class="ob-managed-bill" href="' + esc(m.billing_console_url) + '" target="_blank" rel="noopener noreferrer">' + esc(readText("workbench.onboarding-model-slide.managed-view-billing")) + '</a>' : '';
    const notice = !m.signed_in
      ? '<p class="ob-managed-notice">' + esc(readText("workbench.onboarding-model-slide.managed-sign-in-hint")) + '</p>'
      : zeroCredits(m.available_credits)
        ? '<p class="ob-managed-notice">' + esc(readText("workbench.onboarding-model-slide.managed-no-credits-hint")) + '</p>'
        : m.unavailable_reason === 'gateway_unavailable'
          ? '<p class="ob-managed-notice">' + esc(readText("workbench.onboarding-model-slide.managed-unavailable-hint")) + '</p>' : '';
    const list = models.map(item => {
      const picked = item.model_id === managedModel;
      const tag = item.model_id === 'molis/deepseek-flash'
        ? readText("workbench.onboarding-model-slide.managed-tag-flash")
        : readText("workbench.onboarding-model-slide.managed-tag-pro");
      return '<button type="button" role="radio" aria-checked="' + (picked ? 'true' : 'false') + '" class="ob-managed-model' + (picked ? ' is-picked' : '') + '" data-ob-model-act="pick-managed-model" data-ob-pick-model="' + esc(item.model_id) + '">'
        + '<span class="ob-managed-model__radio" aria-hidden="true">' + (picked ? glyph('check') : '') + '</span>'
        + '<span class="ob-managed-model__body"><span class="ob-managed-model__name">' + esc(item.display_name || item.model_id) + '</span><span class="ob-managed-model__tag">' + esc(tag) + '</span></span>'
        + '<span class="ob-managed-model__hint">' + esc(item.est_credits_hint || '') + '</span></button>';
    }).join('');
    return '<div class="ob-managed-panel" role="tabpanel" data-ob-managed' + (tab === 'managed' ? '' : ' hidden') + '>'
      + '<div class="ob-managed-top"><span class="ob-managed-ledger">' + esc(ledger) + '</span><span class="ob-managed-credit"><strong>' + esc(balance) + '</strong>' + bill + '</span></div>'
      + notice
      + '<div class="ob-managed-models" role="radiogroup" aria-label="' + esc(readText("workbench.onboarding-model-slide.managed-models-label")) + '">' + list + '</div>'
      + '<p class="ob-managed-note">' + esc(readText("workbench.onboarding-model-slide.managed-track-note")) + '</p></div>';
  };
  const hostOf = url => { try { const u = new URL(url); return u.host + (u.pathname && u.pathname !== '/' ? u.pathname.replace(/\/+$/, '') : ''); } catch { return url || ''; } };
  const remember = () => {
    const key = document.querySelector('[data-ob-key]');
    const model = document.querySelector('[data-ob-model-id]');
    const base = document.querySelector('[data-ob-base]');
    if (key) typed.key = key.value;
    if (model) typed.modelId = model.value;
    if (base) typed.base = base.value;
  };
  const restore = () => {
    const key = document.querySelector('[data-ob-key]');
    const model = document.querySelector('[data-ob-model-id]');
    const base = document.querySelector('[data-ob-base]');
    if (key) key.value = typed.key;
    if (model) model.value = typed.modelId;
    if (base) base.value = typed.base;
  };
  const tile = item => '<button type="button" class="ob-provider-tile" aria-pressed="' + (item.template_id === templateId ? 'true' : 'false') + '" data-ob-template="' + esc(item.template_id) + '">'
    + '<span class="ob-provider-tile__name">' + esc(item.display_name) + '</span>'
    + '<span class="ob-provider-tile__check" aria-hidden="true">' + glyph('check') + '</span>'
    + '</button>';
  const fetchedList = chosen => {
    if (!fetchedModels) return '';
    if (!fetchedModels.length) return '<p class="ob-quiet">' + esc(readText("workbench.onboarding-model-slide.no-models-returned")) + '</p>';
    const current = typed.modelId.trim();
    return '<div class="ob-fetched-box">'
      + '<div class="ob-fetched-head"><span>' + esc(globalThis.t.text("workbench.onboarding-model-slide.fetched-models-count", { name: chosen.display_name, count: fetchedModels.length })) + '</span><span>' + esc(readText("workbench.onboarding-model-slide.click-to-pick-model")) + '</span></div>'
      + '<div class="ob-fetched-list" role="listbox">' + fetchedModels.map(m => {
        const picked = current === m.model_id;
        return '<button type="button" class="ob-model-opt' + (picked ? ' is-picked' : '') + '" role="option" aria-selected="' + (picked ? 'true' : 'false') + '" data-ob-model-act="pick-model" data-ob-pick-model="' + esc(m.model_id) + '">'
          + '<span class="ob-model-opt__id">' + esc(m.model_id) + '</span>'
          + '<span class="ob-model-opt__meta">' + (m.display_name && m.display_name !== m.model_id ? '<span class="ob-model-opt__tag">' + esc(m.display_name) + '</span>' : '') + '<span class="ob-model-opt__ck" aria-hidden="true">' + (picked ? glyph('check') : '') + '</span></span>'
          + '</button>';
      }).join('') + '</div></div>';
  };
  const right = () => {
    const problem = host.problem();
    const problemLine = problem ? '<p class="ob-error" role="alert">' + esc(problem) + '</p>' : '';
    if (!data) return draw.stageHead(readText("workbench.onboarding-model-slide.common-providers"), '') + draw.note(readText("workbench.onboarding-model-slide.preparing"), 'clock') + problemLine;
    const templates = data.templates || [];
    const chosen = templateOf(templateId);
    const cloud = templates.filter(item => !item.no_key && item.fills_base_url);
    const localAndCustom = templates.filter(item => item.no_key || !item.fills_base_url);
    const infoTip = '<span class="ob-info-tip">'
      + '<button type="button" class="ob-info-tip__btn" aria-label="' + esc(readText("workbench.onboarding-model-slide.local-and-custom-info")) + '">' + glyph('info') + '</button>'
      + '<span class="ob-info-tip__pop" role="tooltip">'
      + '<p><strong>' + esc(readText("workbench.onboarding-model-slide.local-models-label")) + '</strong> ' + esc(readText("workbench.onboarding-model-slide.local-models-tip")) + '</p>'
      + '<p><strong>' + esc(readText("workbench.onboarding-model-slide.custom-compat-label")) + '</strong> ' + esc(readText("workbench.onboarding-model-slide.custom-compat-tip")) + '</p>'
      + '</span></span>';
    const groups = '<div class="ob-provider-groups" role="group" aria-label="' + esc(readText("workbench.onboarding-model-slide.common-providers")) + '">'
      + (cloud.length ? '<div class="ob-provider-section"><span class="ob-provider-section__label">' + esc(readText("workbench.onboarding-model-slide.cloud-api")) + '</span><div class="ob-provider-grid">' + cloud.map(tile).join('') + '</div></div>' : '')
      + (localAndCustom.length ? '<div class="ob-provider-section"><div class="ob-provider-section__head"><span class="ob-provider-section__label">' + esc(readText("workbench.onboarding-model-slide.local-and-custom")) + '</span>' + infoTip + '</div><div class="ob-provider-grid ob-provider-grid--local">' + localAndCustom.map(tile).join('') + '</div></div>' : '')
      + '</div>';
    const missing = !chosen ? '' : chosen.no_key
      ? globalThis.t.text("workbench.onboarding-model-slide.name-runs-on-computer-no-key-needed", { name: chosen.display_name })
      : !chosen.fills_base_url
      ? globalThis.t.text("workbench.onboarding-model-slide.name-format-chosen-still-needed-base-url-api", { name: chosen.display_name })
      : !chosen.fills_model
        ? globalThis.t.text("workbench.onboarding-model-slide.name-address-format-filled-still-needed-api-key", { name: chosen.display_name })
        : globalThis.t.text("workbench.onboarding-model-slide.name-address-format-model-filled-still-needed-api", { name: chosen.display_name });
    const defaultModelId = draft?.provider?.models?.[0]?.model_id || '';
    const showModelInput = Boolean(chosen && (!chosen.fills_model || editModel));
    const prefillBar = draft && chosen?.fills_base_url
      ? '<div class="ob-prefill-bar">'
        + (draft.provider?.base_url ? '<span class="ob-meta-chip"><strong>' + esc(readText("workbench.onboarding-model-slide.endpoint-label")) + '</strong>' + esc(hostOf(draft.provider.base_url)) + '</span>' : '')
        + (chosen.fills_model && !editModel && defaultModelId
          ? '<span class="ob-meta-chip"><strong>' + esc(readText("workbench.onboarding-model-slide.model-label")) + '</strong>' + esc(defaultModelId)
            + '<button type="button" class="ob-chip-act" data-ob-model-act="edit-model">' + esc(readText("workbench.onboarding-model-slide.change-or-fetch-model")) + '</button></span>'
          : '')
        + '</div>'
      : '';
    const baseField = chosen && !chosen.fills_base_url
      ? '<div class="ob-cfg-block"><label class="ob-label" for="ob-model-base">' + esc(readText("workbench.onboarding-model-slide.base-url")) + '</label><input class="mw-input ob-input-mono" id="ob-model-base" data-ob-model-field type="url" inputmode="url" data-ob-base autocomplete="off" spellcheck="false" placeholder="https://api.example.com/v1"></div>'
      : '';
    const keyField = chosen?.no_key ? '' : '<div class="ob-cfg-block"><label class="ob-label" for="ob-model-key">' + esc(readText("workbench.onboarding-model-slide.api-key")) + '</label><div class="ob-input-wrap"><input class="mw-input ob-input-mono ob-input-has-eye" id="ob-model-key" data-ob-model-field type="' + (showKey ? 'text' : 'password') + '" data-ob-key autocomplete="off" spellcheck="false"><button type="button" class="ob-eye-btn" data-ob-model-act="toggle-key" aria-label="' + esc(readText("workbench.onboarding-model-slide.toggle-key-visibility")) + '">' + glyph(showKey ? 'eye-off' : 'eye') + '</button></div></div>';
    const modelField = !showModelInput ? '' : '<div class="ob-cfg-block">'
      + '<div class="ob-field-head"><label class="ob-label" for="ob-model-id">' + esc(readText("workbench.onboarding-model-slide.model-id")) + '</label>'
      + (chosen.fills_model && defaultModelId ? '<button type="button" class="ob-cfg-link" data-ob-model-act="reset-model">' + esc(globalThis.t.text("workbench.onboarding-model-slide.restore-default-model", { model: defaultModelId })) + '</button>' : '')
      + '</div>'
      + '<div class="ob-input-row"><div class="ob-input-wrap"><input class="mw-input ob-input-mono" id="ob-model-id" data-ob-model-field data-ob-model-id autocomplete="off" spellcheck="false"></div>'
      + '<button type="button" class="ob-fetch-btn" data-ob-model-act="fetch-models"' + (fetching || saving ? ' disabled' : '') + '><span class="' + (fetching ? 'ob-spin' : '') + '" aria-hidden="true">' + glyph('refresh') + '</span><span>' + esc(readText(fetching ? "workbench.onboarding-model-slide.fetching-models" : "workbench.onboarding-model-slide.fetch-models")) + '</span></button></div>'
      + (fetchError ? '<p class="ob-error" role="alert">' + esc(fetchError) + '</p>' : '')
      + fetchedList(chosen)
      + '</div>';
    const connected = host.modelLabel();
    const idleLead = connected
      ? readText("workbench.onboarding-model-slide.connected-text-select-goes")
      : readText("workbench.onboarding-model-slide.pick-common-provider-its-address-format-filled-add");
    const form = !draft
      ? '<div class="ob-model-idle">' + glyph(connected ? 'check' : 'key') + '<span>' + esc(idleLead) + '</span></div>'
      : '<div class="ob-model-form">'
        + '<div class="ob-model-tray__head"><div class="ob-model-tray__lead">' + glyph('key') + '<span>' + esc(missing) + '</span></div>' + prefillBar + '</div>'
        + baseField + keyField + modelField
        + (statusText ? '<p class="ob-quiet" role="status">' + esc(statusText) + '</p>' : '')
        + (errorText ? '<p class="ob-error" role="alert">' + esc(errorText) + '</p>' : '')
        + '<div class="ob-model-tray__foot">'
        + '<span class="ob-model-tray__hint">' + glyph('shield') + '<span>' + esc(readText(chosen?.no_key ? "workbench.onboarding-model-slide.local-no-key-hint" : "workbench.onboarding-model-slide.stored-only-computer-not-shown-again-after-saving")) + '</span></span>'
        + '<button type="button" class="ob-inline-act" data-action="model-test"' + (saving || fetching ? ' disabled' : '') + '>' + glyph('link') + '<span>' + esc(readText("workbench.onboarding-model-slide.test-connection")) + '</span></button>'
        + '</div>'
        + '</div>';
    const byokPanel = '<div class="ob-byok-panel" role="tabpanel" data-ob-byok' + (tab === 'byok' ? '' : ' hidden') + '>' + groups + form + '</div>';
    return draw.stageHead(readText("workbench.onboarding-model-slide.choose-model-source"), esc(connected))
      + problemLine
      + tabsHtml()
      + (errorText && !draft ? '<p class="ob-error" role="alert">' + esc(errorText) + '</p>' : '')
      + managedPanel() + byokPanel
      + (host.staleSummaryHtml ? host.staleSummaryHtml() : '');
  };
  const leftNotes = () => '<div class="ob-model-notes">'
    + '<p class="ob-model-note">' + glyph('shield') + '<span>' + esc(readText("workbench.onboarding-model-slide.note-tracks-independent")) + '</span></p>'
    + '<p class="ob-model-note">' + glyph('sparkles') + '<span>' + esc(readText("workbench.onboarding-model-slide.note-fetch-and-organize")) + '</span></p>'
    + '</div>';
  const view = () => {
    const offer = host.startOffer();
    const managedMode = tab === 'managed';
    const proceedLabel = managedMode ? readText("workbench.context-onboarding.start-organizing") : offer.label;
    const proceedDisabled = offer.disabled || saving || (managedMode && !managedReady());
    const proceed = draw.primaryText(proceedLabel, 'start', { disabled: proceedDisabled });
    const skipGhost = draw.btn({ variant: 'ghost', label: proceedLabel, disabled: proceedDisabled, attrs: { 'data-action': 'start' } });
    return {
      kind: 'onboard', view: 'model', step: 'model',
      left: draw.question(readText("workbench.onboarding-model-slide.connect-text-model"), readText("workbench.onboarding-model-slide.originals-kept-device-connect-write-summary-later")) + leftNotes() + (host.scopeDeltaHtml ? host.scopeDeltaHtml() : ''),
      right: right(),
      bar: {
        start: draw.exitButton() + draw.stepsBar('model'),
        center: draft
          ? (saving ? draw.barStatus({ glyph: 'key', title: readText("workbench.onboarding-model-slide.text-model"), caption: readText(checking ? "workbench.onboarding-model-slide.checking-connection" : "workbench.onboarding-model-slide.saving") }) : skipGhost)
          : (saving ? draw.barStatus({ glyph: 'sparkles', title: readText("workbench.onboarding-model-slide.tab-managed"), caption: readText("workbench.onboarding-model-slide.saving") }) : ''),
        end: draft
          ? draw.secondary("common.control.back", 'model-back', { icon: 'back' })
            + draw.primary("workbench.onboarding-model-slide.save-configuration", 'model-save', { disabled: saving })
          : draw.secondary("common.control.back", 'model-back', { icon: 'back' }) + proceed,
      },
    };
  };
  const paint = (focus, part) => { host.render(focus, part); restore(); };
  const load = async template => molisWorkRequest('/api/settings/models?setup=1' + (template ? '&template=' + encodeURIComponent(template) : ''), { fallback: readText("workbench.onboarding-model-slide.cannot-load-model-settings") });
  const fail = error => molisWorkRequest.text(error, readText("workbench.onboarding-model-slide.model-settings-operation-failed"));
  globalThis.molisWorkOnboardingModel = {
    get active() { return active; },
    ensure() {
      if (opening) return;
      if (data) { active = true; return; }
      void this.act('model');
    },
    close() { turn += 1; active = false; opening = false; saving = false; fetching = false; },
    isManagedTab() { return active && tab === 'managed'; },
    needsByokPersist() { return active && tab === 'byok' && managedData().active_track !== 'byok'; },
    async saveByokSelection() {
      await molisWorkRequest('/api/settings/models/managed', {
        method: 'POST', fallback: readText("workbench.onboarding-model-slide.model-settings-operation-failed"),
        body: { active_track: 'byok' },
      });
    },
    async saveManagedSelection() {
      const m = managedData(), models = managedModels();
      const modelId = models.some(item => item.model_id === managedModel) ? managedModel : chooseManagedModel();
      await molisWorkRequest('/api/settings/models/managed', {
        method: 'POST', fallback: readText("workbench.onboarding-model-slide.model-settings-operation-failed"),
        body: { active_track: 'managed', model_id: modelId },
      });
      managedModel = modelId;
    },
    view,
    async ui(kind, value) {
      if (!active) return;
      if (kind === 'tab-managed' || kind === 'tab-byok') {
        if (draft) remember();
        tab = kind === 'tab-byok' ? 'byok' : 'managed';
        errorText = ''; fetchError = '';
        paint(undefined, 'right');
        return;
      }
      if (kind === 'pick-managed-model' && value) {
        managedModel = value;
        errorText = '';
        paint(undefined, 'right');
        return;
      }
      if (!draft) return;
      remember();
      if (kind === 'toggle-key') {
        showKey = !showKey;
        paint('ob-model-key', 'right');
        return;
      }
      if (kind === 'edit-model') {
        editModel = true;
        if (!typed.modelId) typed.modelId = draft.provider?.models?.[0]?.model_id || '';
        fetchError = '';
        paint('ob-model-id', 'right');
        return;
      }
      if (kind === 'reset-model') {
        editModel = false;
        typed.modelId = '';
        fetchedModels = null;
        fetchError = '';
        paint(undefined, 'right');
        return;
      }
      if (kind === 'pick-model' && value) {
        typed.modelId = value;
        fetchError = '';
        paint('ob-model-id', 'right');
        return;
      }
      if (kind === 'fetch-models') {
        if (fetching || saving) return;
        const chosen = templateOf(templateId);
        const provider = draft.provider;
        const base = (document.querySelector('[data-ob-base]') ? typed.base : provider.base_url).trim();
        const mine = ++turn;
        fetching = true; fetchError = ''; errorText = '';
        paint(undefined, 'right');
        try {
          const result = await molisWorkRequest('/api/settings/models/' + encodeURIComponent(provider.provider_id) + '/models', {
            method: 'POST', fallback: readText("workbench.onboarding-model-slide.model-settings-operation-failed"),
            body: {
              base_url: base, api_format: provider.api_format, auth_mode: chosen?.no_key ? 'none' : 'key',
              connection_id: '', ...(typed.key.trim() ? { api_key: typed.key.trim() } : {}),
            },
          });
          if (mine !== turn) return;
          fetchedModels = Array.isArray(result?.models) ? result.models : [];
          if (!typed.modelId.trim() && fetchedModels.length) typed.modelId = fetchedModels[0].model_id;
        } catch (error) {
          if (mine !== turn) return;
          fetchError = fail(error);
        } finally {
          if (mine === turn) { fetching = false; paint(fetchError ? (!typed.key.trim() && !chosen?.no_key ? 'ob-model-key' : 'ob-model-id') : 'ob-model-id', 'right'); }
        }
      }
    },
    async act(action) {
      if (action === 'model') {
        host.showModel();
        if (opening) return;
        if (data) { active = true; host.render(); return; }
        opening = true;
        const mine = ++turn;
        try {
          data = await load(null);
          if (mine !== turn) return;
          templateId = null; draft = null; errorText = ''; statusText = ''; fetchError = '';
          showKey = false; editModel = false; fetchedModels = null;
          typed.key = ''; typed.modelId = ''; typed.base = '';
          tab = chooseTab(); managedModel = chooseManagedModel();
          active = true;
        } catch (error) {
          if (mine !== turn) return;
          data = { templates: [], managed: { signed_in: false, space_kind: 'local', active_track: 'byok', selected_model_id: 'molis/deepseek-flash', available_credits: null, billing_console_url: null, unavailable_reason: 'not_signed_in', models: [] } };
          draft = null; templateId = null; tab = 'byok'; managedModel = chooseManagedModel();
          errorText = fail(error); active = true;
        } finally { opening = false; }
        if (mine === turn) host.render();
        return;
      }
      if (action === 'model-back') {
        turn += 1; active = false; saving = false; fetching = false;
        host.reviewFiles();
        await host.reload();
        host.render();
        return;
      }
      if ((action !== 'model-save' && action !== 'model-test') || !draft || saving) return;
      remember();
      const provider = draft.provider;
      const mine = ++turn;
      // 「保存配置」 saves at once (BLIND-16); 「测试连接」 asks the model first and keeps the setup only when it answers, so a failed test
      // leaves nothing saved and what was typed still here.
      checking = action === 'model-test';
      saving = true; errorText = ''; fetchError = ''; statusText = readText(checking ? "workbench.onboarding-model-slide.checking-connection" : "workbench.onboarding-model-slide.saving");
      paint();
      try {
        const modelInput = document.querySelector('[data-ob-model-id]');
        const defaultId = provider.models[0]?.model_id || '';
        const modelId = (modelInput ? typed.modelId : defaultId).trim();
        const base = (document.querySelector('[data-ob-base]') ? typed.base : provider.base_url).trim();
        const modelRows = (provider.models.length && modelId === defaultId)
          ? provider.models.map((row, index) => ({ model_id: index === 0 ? modelId : row.model_id, enabled: row.enabled !== false }))
          : [{ model_id: modelId, enabled: true }];
        await molisWorkRequest('/api/settings/models/' + encodeURIComponent(provider.provider_id), {
          method: 'POST', fallback: readText("workbench.onboarding-model-slide.model-settings-operation-failed"),
          body: {
            // Cache and thinking are the template's, or the defaults (D-53).
            check_connection: checking, display_name: provider.display_name, base_url: base, api_format: provider.api_format,
            enabled: true, ...(provider.prompt_cache ? { prompt_cache: provider.prompt_cache } : {}), ...(provider.thinking ? { thinking: provider.thinking } : {}),
            ...(provider.auth_mode ? { auth_mode: provider.auth_mode } : {}),
            models: modelRows,
            connection_id: '',
            ...(typed.key.trim() ? { api_key: typed.key.trim() } : {}),
          },
        });
        if (mine !== turn) return;
        saving = false; active = false; typed.key = ''; statusText = ''; draft = null; templateId = null;
        showKey = false; editModel = false; fetchedModels = null; fetchError = '';
        await host.reload();
        host.render();
      } catch (error) {
        if (mine !== turn) return;
        saving = false; errorText = fail(error); statusText = '';
        paint('ob-model-key');
      }
    },
    async pick(id) {
      if (!active || saving || opening) return;
      remember();
      const mine = ++turn;
      opening = true; errorText = ''; fetchError = '';
      try {
        const next = await load(id);
        if (mine !== turn) return;
        draft = next.draft || null;
        templateId = draft ? id : null;
        showKey = false; editModel = false; fetchedModels = null;
        if (!draft) errorText = readText("workbench.onboarding-model-slide.cannot-load-model-settings");
        else { typed.key = ''; typed.modelId = ''; typed.base = ''; }
      } catch (error) {
        if (mine !== turn) return;
        errorText = fail(error);
      } finally { opening = false; }
      if (mine === turn) {
        const chosen = templateOf(templateId);
        const focusId = !draft ? undefined : !chosen?.fills_base_url ? 'ob-model-base' : chosen?.no_key ? 'ob-model-id' : 'ob-model-key';
        paint(focusId, 'right');
      }
    },
  };
  document.addEventListener('input', event => {
    if (!active) return;
    if (event.target?.matches?.('[data-ob-model-id]')) {
      typed.modelId = event.target.value;
      const current = typed.modelId.trim();
      document.querySelectorAll('[data-ob-pick-model]').forEach(btn => {
        const picked = btn.dataset.obPickModel === current;
        btn.classList.toggle('is-picked', picked);
        btn.setAttribute('aria-selected', picked ? 'true' : 'false');
        const ck = btn.querySelector('.ob-model-opt__ck');
        if (ck) ck.innerHTML = picked ? glyph('check') : '';
      });
    }
  });
  document.addEventListener('keydown', event => {
    if (!active) return;
    if (event.key === 'Escape') {
      const target = event.target;
      if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;
      event.preventDefault();
      void globalThis.molisWorkOnboardingModel.act('model-back');
    } else if (event.key === 'Enter' && event.target?.matches?.('[data-ob-model-field]') && !event.isComposing) {
      event.preventDefault();
      document.querySelector('[data-action="model-save"]:not(:disabled)')?.click();
    }
  });
})();
`;
