import { readFileSync } from "node:fs";

/**
 * Bound both on the standalone page and when the same document enters the settings stage. It starts with the service-connection
 * parts' progress program (src/browser/model-settings-progress.ts, bundled into dist/ when the package builds), which moves the
 * first key's steps; the page does not carry a copy of it.
 */
export const MODEL_SETTINGS_CLIENT_SCRIPT = readFileSync(new URL("../../dist/model-settings-progress.js", import.meta.url), "utf8").trim() + `
(() => {
  if (globalThis.molisWorkBindModelSettings) return;
  const bound = new WeakSet();
  let otherTabs = null;
  try { otherTabs = new BroadcastChannel('molis-work:model-ready'); } catch (error) { otherTabs = null; }
  const bind = (scope, options = {}) => {
    const roots = [...scope.querySelectorAll('[data-model-settings]')];
    if (scope.matches?.('[data-model-settings]')) roots.push(scope);
    roots.forEach((root) => {
      if (bound.has(root)) return;
      bound.add(root);
      const find = (selector) => root.querySelector(selector);
      let busy = false;
      let dirty = false;
      const status = (text, failed, undo) => {
        const line = find('[data-model-status]');
        line.replaceChildren();
        line.append(document.createTextNode(text));
        if (undo) {
          const btn = document.createElement('button');
          btn.type = 'button'; btn.className = 'mw-btn mw-btn--ghost mw-btn--sm'; btn.dataset.modelUndoRemove = '';
          btn.textContent = globalThis.t.text("common.control.undo");
          btn.addEventListener('click', () => { void undo(); });
          line.append(document.createTextNode(' '), btn);
        }
        line.toggleAttribute('data-failed', Boolean(failed)); line.setAttribute('aria-live', failed ? 'assertive' : 'polite');
        if (failed) line.scrollIntoView({ block: 'nearest' });
      };
      // A refused key is said under its own field (§13.1), and goes once the person changes it.
      let edits = 0, recheck = 0;
      const keyControl = () => { const field = find('[data-model-key-field]'); return field && !field.hidden ? find('[data-model-api-key]') : find('[data-model-connection]'); };
      const clearRefusal = () => { root.querySelectorAll('[data-model-key-error]').forEach((node) => node.remove()); root.querySelectorAll('[aria-invalid]').forEach((node) => node.removeAttribute('aria-invalid')); };
      const progress = (at, state) => { const node = find('[data-connection-progress]'); if (node) globalThis.molisWorkConnectionProgress?.(node, { at, state }); };
      root.addEventListener('input', (event) => {
        // The backup model saves on its own (below): it is not part of the provider form.
        if (event.target.closest?.('[data-model-fallback]')) return;
        // Filtering the fetched list changes nothing on the form.
        if (event.target.closest?.('[data-model-picker]')) { const words = event.target.value.trim().toLowerCase(); picks().forEach((o) => { o.hidden = Boolean(words) && !o.textContent.toLowerCase().includes(words); }); return; }
        if (event.target.matches?.('[data-model-api-key], [data-model-connection]')) clearRefusal();
        edits += 1; dirty = true; status(globalThis.t.text("workbench.settings-models.unsaved-changes"));
      });
      const picks = () => [...root.querySelectorAll('[data-model-pick]')];
      const ids = () => [...root.querySelectorAll('[data-model-rows] [data-model-id]')];
      const markListed = () => { const listed = ids().map((input) => input.value.trim()); picks().forEach((o) => o.setAttribute('aria-selected', String(listed.includes(o.dataset.modelPick)))); };
      const pick = (id) => {
        if (ids().some((input) => input.value.trim() === id)) return status(globalThis.t.text("workbench.settings-models.model-already-list", { model: id }));
        let input = ids().find((field) => !field.value.trim());
        if (!input) { find('[data-model-rows] .model-field-hint')?.remove(); find('[data-model-rows]').append(find('[data-model-row-template]').content.cloneNode(true)); input = ids().at(-1); }
        input.value = id; dirty = true; markListed();
        status(globalThis.t.text("workbench.settings-models.added-model-save-use", { model: id }));
      };
      root.addEventListener('keydown', (event) => {
        if (event.isComposing || event.keyCode === 229) return;
        const first = event.target.matches?.('[data-model-picker] input') && picks().find((o) => !o.hidden);
        // The save button shows ↵: Enter in one of the form's text fields saves, as it says.
        if (!first && event.key === 'Enter' && event.target.matches?.('[data-model-detail] input:not([type=checkbox]):not([role=combobox])')) { event.preventDefault(); find('[data-model-save]')?.click(); return; }
        if (!first || !['ArrowDown', 'Enter'].includes(event.key)) return;
        event.preventDefault();
        if (event.key === 'Enter') pick(first.dataset.modelPick); else first.focus();
      });
      // Thinking within a budget is sent as the budget itself (BLIND-19); the words are sent as they are.
      const thinking = () => {
        const mode = find('[data-model-thinking]')?.value;
        return mode === 'budget' ? { type: 'enabled', budget_tokens: Number(find('[data-model-thinking-budget]')?.value) } : mode;
      };
      // The key the form would save with: a typed one, else the chosen connection (the saved one when neither).
      const noKey = () => Boolean(find('[data-model-no-key]')?.checked);
      const credential = () => {
        if (noKey()) return {};
        const field = find('[data-model-key-field]'), key = field && !field.hidden ? find('[data-model-api-key]')?.value.trim() : '';
        return { connection_id: find('[data-model-connection]')?.value || '', ...(key ? { api_key: key } : {}) };
      };
      const refresh = async (query = '') => {
        clearTimeout(recheck); recheck = 0; edits += 1;
        const doc = new DOMParser().parseFromString(await molisWorkRequest('/settings/models' + query, { as: 'text', fallback: globalThis.t.text("workbench.settings-models.cannot-load-model-settings") }), 'text/html');
        const replacement = doc.querySelector('[data-model-settings]');
        if (!replacement) throw new Error(globalThis.t.text("workbench.settings-models.model-settings-page-incomplete"));
        clearTimeout(recheck); recheck = 0; edits += 1;
        root.replaceChildren(...replacement.childNodes);
        dirty = false;
      };
      const mutate = (path, body, method = 'POST') => molisWorkRequest('/api/settings/models/' + path, { method, body, fallback: globalThis.t.text("workbench.settings-models.model-settings-operation-failed") });
      // A key the save or removal left with no model using it: it stays in Connectors until the person removes it.
      const released = (key) => {
        const box = find('[data-model-released]');
        if (!box || !key) return;
        box.dataset.connection = key.connection_id; box.dataset.revision = key.revision; box.hidden = false;
        box.querySelector('p').textContent = globalThis.t.text("workbench.settings-models.previous-key-no-longer-used-any-model-still");
      };
      // A save the check refused: nothing was written, and a saved provider keeps working on what it had (§13.1). A refused key is
      // said under its field; a rate limit says it is the service's and checks again by itself in a minute unless the form changed.
      const refused = (error) => {
        const name = find('[data-model-name]')?.value || '', kept = find('[data-model-detail]')?.hasAttribute('data-model-saved');
        const unsaved = kept ? globalThis.t.text("workbench.settings-models.nothing-was-saved-current-setup-keeps-working") : globalThis.t.text("workbench.settings-models.not-saved-yet-what-typed-still-here");
        if (error?.code === 'model_provider.key_rejected') {
          progress(0, 'failed');
          // A saved provider is replacing its key only when a new one was typed or another saved connection chosen; otherwise the
          // key refused is the one it uses now, and "the old one keeps working" would be untrue. "Use a new key" with the field left
          // empty chooses no connection (an empty value), so it sends nothing new.
          const select = find('[data-model-connection]'), typed = find('[data-model-key-field]:not([hidden]) [data-model-api-key]')?.value.trim();
          const replacing = !kept || Boolean(typed) || Boolean(select?.value && select.value !== (select.querySelector('option[selected]') ?? select.options[0])?.value);
          const control = keyControl(), note = document.createElement('p');
          note.className = 'mw-field__error'; note.setAttribute('role', 'alert'); note.dataset.modelKeyError = '';
          note.textContent = !kept ? globalThis.t.text("workbench.settings-models.name-refused-key-may-have-expired-been-copied", { name })
            : replacing ? globalThis.t.text("workbench.settings-models.name-refused-new-key-current-key-keeps-working", { name })
            : globalThis.t.text("workbench.settings-models.name-refused-key-uses-now-may-have-expired", { name });
          control?.setAttribute('aria-invalid', 'true'); control?.closest('.model-field')?.append(note);
          setTimeout(() => control?.focus()); // after the form is unlocked
          return status(replacing ? unsaved : globalThis.t.text("workbench.settings-models.nothing-was-saved"), true);
        }
        if (error?.code === 'model_provider.rate_limited') {
          progress(1, 'hold');
          clearTimeout(recheck);
          const box = find('[data-model-limited]'), seen = edits, wait = 60000, providerId = find('[data-model-detail]')?.dataset.modelDetail;
          const time = globalThis.t.text("common.generated.formatted", { value: { kind: "date", at: new Date(Date.now() + wait).toISOString(), style: "time" } });
          // What was kept is said once, on the status line.
          box.querySelector('p').textContent = globalThis.t.text("workbench.settings-models.services-side-not-something-typed-wrong-checks-again", { minutes: 1, time });
          box.hidden = false;
          recheck = setTimeout(() => { if (root.isConnected && box.isConnected && !box.hidden && edits === seen && find('[data-model-detail]')?.dataset.modelDetail === providerId) find('[data-model-recheck]')?.click(); }, wait);
          return status(unsaved, true);
        }
        progress(1, 'failed');
        status(molisWorkRequest.text(error, globalThis.t.text("workbench.settings-models.operation-failed-input-preserved")), true);
      };
      root.addEventListener('click', async (event) => {
        const button = event.target.closest('button');
        if (!button || !root.contains(button) || busy) return;
        const detail = find('[data-model-detail]');
        const provider = detail?.dataset.modelDetail;
        const query = provider ? '?provider=' + encodeURIComponent(provider) : '';
        let locked = [];
        const begin = () => {
          busy = true; root.setAttribute('aria-busy', 'true');
          locked = [...root.querySelectorAll('button,input,select')].filter((control) => !control.disabled);
          locked.forEach((control) => { control.disabled = true; });
        };
        try {
          if (button.matches('[data-model-add]')) {
            find('[data-model-rows]').append(find('[data-model-row-template]').content.cloneNode(true));
            find('[data-model-rows]').querySelectorAll('.model-field-hint').forEach((node) => node.remove());
            [...root.querySelectorAll('[data-model-id]')].at(-1)?.focus();
            dirty = true; return;
          }
          if (button.matches('[data-model-remove]')) { button.closest('[data-model-row]').remove(); dirty = true; markListed(); return; }
          if (button.matches('[data-model-pick]')) { pick(button.dataset.modelPick); return; }
          if (button.matches('[data-model-fetch]')) {
            begin(); status(globalThis.t.text("workbench.settings-models.asking-service-its-models"));
            const { models = [] } = await mutate(encodeURIComponent(provider) + '/models', {
              base_url: find('[data-model-base-url]').value, api_format: find('[data-model-api-format]').value, auth_mode: noKey() ? 'none' : 'key', ...credential(),
            });
            const picker = find('[data-model-picker]'), input = picker.querySelector('input');
            picker.querySelector('[role=listbox]').replaceChildren(...models.map((model) => {
              const option = document.createElement('button');
              option.type = 'button'; option.setAttribute('role', 'option'); option.dataset.modelPick = option.textContent = model.model_id;
              if (model.display_name) { const name = document.createElement('span'); name.className = 'model-picker-name'; name.textContent = model.display_name; option.append(name); }
              return option;
            }));
            picker.hidden = false; input.value = ''; input.setAttribute('aria-expanded', String(models.length > 0)); markListed();
            status(models.length ? globalThis.t.text("workbench.settings-models.service-offers-count-count-pick-one-add", { count: models.length }) : globalThis.t.text("workbench.settings-models.service-listed-no-models-type-model-name-instead"));
            if (models.length) setTimeout(() => input.focus());
            return;
          }
          // 1M, 256K, 1,050,000 or 200000: whole tokens, undefined when left empty, NaN when it is none of these.
          const tokensOf = (row, selector) => {
            const field = row.querySelector(selector);
            if (!field) return undefined;
            const typed = field.value.replace(/[\\s,，]/g, '');
            if (!typed) return undefined;
            const [, digits, unit] = /^(\\d+(?:\\.\\d+)?)([km]?)$/i.exec(typed) ?? [];
            const tokens = Math.round(Number(digits) * { '': 1, k: 1e3, m: 1e6 }[(unit ?? '').toLowerCase()]);
            return tokens > 0 ? tokens : NaN;
          };
          const windowOf = (row) => tokensOf(row, '[data-model-window]');
          const maxOutputOf = (row) => tokensOf(row, '[data-model-max-output]');
          const snapshotProvider = () => ({
            check_connection: false,
            display_name: find('[data-model-name]').value,
            base_url: find('[data-model-base-url]').value,
            api_format: find('[data-model-api-format]').value,
            enabled: find('[data-model-provider-enabled]').checked,
            prompt_cache: find('[data-model-prompt-cache]').value,
            thinking: thinking(),
            auth_mode: noKey() ? 'none' : 'key',
            models: [...root.querySelectorAll('[data-model-rows] [data-model-row]')].map((row) => ({
              ...JSON.parse(row.dataset.modelRecord || '{}'), model_id: row.querySelector('[data-model-id]').value.trim(),
              enabled: row.querySelector('[data-model-enabled]').checked, reasoning_effort: Boolean(row.querySelector('[data-model-effort]')?.checked),
              vision: { true: true, false: false }[row.querySelector('[data-model-vision]').value],
              context_tokens: windowOf(row), max_output_tokens: maxOutputOf(row), compact_at_percent: row.querySelector('[data-model-compact]').value ? row.querySelector('[data-model-compact]').valueAsNumber : undefined,
            })),
            ...credential(),
          });
          if (button.matches('[data-model-provider-remove]')) {
            const removedId = provider;
            const restore = JSON.parse(detail.dataset.modelRestore);
            begin();
            const result = await mutate(encodeURIComponent(removedId), undefined, 'DELETE');
            if (result.released_key?.connection_id) restore.connection_id = result.released_key.connection_id;
            await refresh();
            status(globalThis.t.text("workbench.settings-models.provider-removed"), false, async () => {
              begin();
              try {
                await mutate(encodeURIComponent(removedId), restore);
                await refresh('?provider=' + encodeURIComponent(removedId));
                status(globalThis.t.text("workbench.settings-models.saved-next-run-test-model-verify-its-response"));
              } catch (error) {
                status(molisWorkRequest.text(error, globalThis.t.text("workbench.settings-models.operation-failed-input-preserved")), true);
              } finally { busy = false; root.removeAttribute('aria-busy'); locked.forEach((control) => { if (control.isConnected) control.disabled = false; }); }
            });
            released(result.released_key);
          } else if (button.matches('[data-model-save], [data-model-recheck], [data-model-save-check]')) {
            // Direct save is the primary path (D-16); explicit check-and-save verifies the connection before writing.
            const checking = button.matches('[data-model-save-check], [data-model-recheck]');
            const rows = [...root.querySelectorAll('[data-model-rows] [data-model-row]')];
            const wrong = rows.map((row) => Number.isNaN(windowOf(row)) ? [row.querySelector('[data-model-window]'), globalThis.t.text("workbench.settings-models.max-window-invalid")]
              : Number.isNaN(maxOutputOf(row)) ? [row.querySelector('[data-model-max-output]'), globalThis.t.text("workbench.settings-models.max-output-invalid")]
              : row.querySelector('[data-model-compact]').checkValidity() ? undefined : [row.querySelector('[data-model-compact]'), globalThis.t.text("workbench.settings-models.compaction-rate-invalid")]).find(Boolean);
            if (wrong) { status(wrong[1], true); wrong[0].focus(); return; }
            clearTimeout(recheck); clearRefusal(); find('[data-model-limited]').hidden = true;
            begin(); status(globalThis.t.text(checking ? "workbench.settings-models.checking-connection-then-saving" : "workbench.settings-models.saving")); if (checking) progress(1, 'running');
            const saved = await mutate(encodeURIComponent(provider), { ...snapshotProvider(), check_connection: checking });
            dirty = false;
            await refresh(query); status(globalThis.t.text(saved.checked ? "workbench.settings-models.connection-check-passed-saved-applies-next-run" : "workbench.settings-models.saved-next-run-test-model-verify-its-response"));
            released(saved.released_key);
            if (saved.first_model_ready) otherTabs?.postMessage('ready');
            await options.saved?.({ first: Boolean(saved.first_model_ready), ready: saved.health?.status === 'ready' });
          } else if (button.matches('[data-model-test]')) {
            if (dirty) { status(globalThis.t.text("workbench.settings-models.save-configuration-before-testing-model")); return; }
            begin(); status(globalThis.t.text("workbench.settings-models.waiting-model"));
            const result = await mutate(encodeURIComponent(provider) + '/test', {
              model_id: button.closest('[data-model-row]').querySelector('[data-model-id]').value,
            });
            status(globalThis.t.text("workbench.settings-models.test-result", { model: result.model_id, message: result.message }));
          } else if (button.matches('[data-model-released-keep]')) {
            find('[data-model-released]').hidden = true; status(globalThis.t.text("workbench.settings-models.old-key-kept-can-remove-connectors"));
          } else if (button.matches('[data-model-released-remove]')) {
            begin();
            const box = find('[data-model-released]');
            await molisWorkRequest('/api/settings/connectors/connections/' + encodeURIComponent(box.dataset.connection) + '/manage', {
              method: 'POST', body: { action: 'remove', expected_revision: box.dataset.revision }, fallback: globalThis.t.text("workbench.settings-models.could-not-remove-old-key-remove-connectors"),
            });
            // Only the list of keys changes; what is being edited stays.
            root.querySelectorAll('[data-model-connection] option').forEach((option) => { if (option.value === box.dataset.connection) option.remove(); });
            box.hidden = true; status(globalThis.t.text("workbench.settings-models.old-key-removed"));
          } else if (button.matches('[data-model-provider], [data-model-add-provider], [data-model-template], [data-model-refresh], [data-model-discard]')) {
            if (dirty && !button.matches('[data-model-discard]')) {
              status(globalThis.t.text("workbench.settings-models.save-discard-changes-before-switching")); return;
            }
            begin();
            const next = button.matches('[data-model-add-provider]') ? '?new=1'
              : button.dataset.modelTemplate ? '?new=1&template=' + encodeURIComponent(button.dataset.modelTemplate)
              : button.dataset.modelProvider ? '?provider=' + encodeURIComponent(button.dataset.modelProvider) : query;
            await refresh(next);
            if (button.dataset.modelTemplate) find('[data-model-api-key]')?.focus();
          }
        } catch (error) {
          if (button.matches('[data-model-save], [data-model-recheck], [data-model-save-check]')) refused(error);
          else status(molisWorkRequest.text(error, globalThis.t.text("workbench.settings-models.operation-failed-input-preserved")), true);
        } finally { busy = false; root.removeAttribute('aria-busy'); locked.forEach((control) => { if (control.isConnected) control.disabled = false; }); }
      });
      const syncKeyField = () => {
        const field = find('[data-model-key-field]');
        const selected = find('[data-model-connection]')?.value;
        if (field) field.hidden = Boolean(selected);
      };
      syncKeyField();
      root.addEventListener('change', (event) => {
        if (event.target.matches('[data-model-connection]')) syncKeyField();
        if (event.target.matches('[data-model-thinking]')) { const field = find('[data-model-thinking-budget-field]'); if (field) field.hidden = event.target.value !== 'budget'; }
        if (event.target.matches('[data-model-no-key]')) { const area = find('[data-model-key-area]'); if (area) area.hidden = event.target.checked; clearRefusal(); }
        if (!event.target.matches('[data-model-api-format]')) return;
        const required = find('[data-model-prompt-cache] option[value=required]');
        if (required) required.disabled = event.target.value !== 'anthropic-messages';
        if (required?.disabled && required.selected) find('[data-model-prompt-cache]').value = 'off';
      });
      // 备用模型 (104-1): read from and written through the assistant preferences. Choosing one is confirmed on one screen first; the
      // origin confirmed is stored with it, and a model since moved to another address shows as not in use until chosen again.
      const fallback = find('[data-model-fallback]');
      if (fallback) {
        const KEY = 'model.fallback_selection', path = '/api/assistant/preferences';
        const choice = fallback.querySelector('[data-model-fallback-choice]'), note = fallback.querySelector('[data-model-fallback-note]');
        const error = fallback.querySelector('[data-model-fallback-error]'), confirm = fallback.querySelector('[data-model-fallback-confirm]');
        let saved;
        const fail = (failure) => { error.hidden = false; molisWorkRequest.show(error, failure); };
        const paint = (item) => {
          saved = item;
          const value = item?.state === 'ok' ? item.value : {};
          const option = value.provider_id ? [...choice.options].find((o) => o.value === JSON.stringify([value.provider_id, value.model_id])) : undefined;
          const moved = Boolean(option) && option.dataset.origin !== value.confirmed_origin;
          choice.value = option && !moved ? option.value : '';
          note.hidden = !moved; note.textContent = moved ? globalThis.t.text("workbench.settings-models.fallback-reconfirm") : '';
          choice.disabled = item?.state !== 'ok';
        };
        const write = async (value) => {
          error.hidden = true; choice.disabled = true;
          try {
            const result = await molisWorkRequest(path, { body: { key: KEY, layer: 'personal', expected_revision: saved.revision, change: { set: value }, request_id: crypto.randomUUID() } });
            paint(result.values[0]);
          } catch (failure) { paint(saved); fail(failure); }
        };
        molisWorkRequest(path, { method: 'GET' }).then((result) => paint(result.values.find((item) => item.key === KEY)), fail);
        choice.addEventListener('change', () => {
          const option = choice.selectedOptions[0];
          if (!option.value) { void write({}); return; }
          confirm.querySelector('[data-model-fallback-backup-name]').textContent = option.textContent;
          confirm.querySelector('[data-model-fallback-receiver]').textContent = option.dataset.service + ' · ' + option.dataset.origin;
          confirm.returnValue = '';
          confirm.showModal();
        });
        confirm.addEventListener('close', () => {
          const option = choice.selectedOptions[0];
          if (confirm.returnValue !== 'confirm' || !option?.value) { paint(saved); return; }
          const [provider_id, model_id] = JSON.parse(option.value);
          void write({ provider_id, model_id, confirmed_origin: option.dataset.origin });
        });
      }
      window.addEventListener('beforeunload', (event) => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });
    });
  };
  globalThis.molisWorkBindModelSettings = bind;
  document.addEventListener('molis-work:settings-embed', (event) => bind(event.detail.root));
  bind(document);
})();
`;
