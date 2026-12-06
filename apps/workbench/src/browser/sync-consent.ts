import type { SpaceSyncPolicy, SyncDevicePreference } from '@molis-ai/molis-work-contracts/modules/sync-replication';
import { syncSelectionGraph, type SyncSelectionCollection } from '../sync-selections.js';

const uiText = globalThis.t;
const consentPath = '/api/sync?view=consent';
type ConsentStatus = { available: false } | {
  available: true;
  device: SyncDevicePreference;
  policy: SpaceSyncPolicy;
  collections: readonly SyncSelectionCollection[];
};

function recommendedCollections(collections: readonly SyncSelectionCollection[]) {
  const graph = syncSelectionGraph(collections);
  const selections = collections.map(row => row.selection);
  const recommended = graph.expand(selections);
  return selections.filter(selection => recommended.has(graph.key(selection)));
}

/** Device consent stays on this Host. A checked recommendation explicitly sets the account's empty sync scope. */
export function createSyncConsent() {
  let currentSpace = '';
  let controller = new AbortController();
  let checking = false;
  let dialog: HTMLDialogElement | null = null;
  const dismiss = () => {
    controller.abort();
    controller = new AbortController();
    dialog?.close();
    dialog?.remove();
    dialog = null;
  };
  const update = async (space: string) => {
    if (space !== currentSpace) {
      currentSpace = space;
      dismiss();
    }
    if (space !== 'account' || checking || dialog || document.hidden || document.querySelector('dialog[open]')) return;
    checking = true;
    const { signal } = controller;
    const fallback = () => uiText.text('workbench.sync-consent.sync-temporarily-unavailable');
    try {
      const state = await molisWorkRequest<ConsentStatus>(consentPath, { signal, fallback: fallback() });
      if (signal.aborted || !state.available || state.device.automatic !== null) return;

      const sheet = document.createElement('dialog');
      dialog = sheet;
      sheet.className = 'mw-dialog mw-dialog--form';
      sheet.dataset.syncConsent = '';
      sheet.setAttribute('aria-labelledby', 'sync-consent-title');
      const shell = document.createElement('div');
      shell.className = 'mw-form mw-dialog__shell';
      const header = document.createElement('header');
      header.className = 'mw-form__header';
      const title = document.createElement('h2');
      title.id = 'sync-consent-title';
      title.textContent = uiText.text('workbench.sync-consent.sync-device');
      header.append(title);
      const body = document.createElement('div');
      body.className = 'mw-form__body';
      const text = document.createElement('p');
      text.textContent = uiText.text('workbench.sync-consent.automatically-sync-selected-personal-space-content-local-space');
      body.append(text);

      const recommendation = document.createElement('input');
      recommendation.type = 'checkbox';
      recommendation.className = 'mw-check';
      recommendation.dataset.slot = 'checkbox';
      recommendation.dataset.syncRecommendation = '';
      if (!state.policy.selections.length && recommendedCollections(state.collections).length) {
        recommendation.checked = true;
        const label = document.createElement('label');
        label.className = 'mw-check-row';
        const text = document.createElement('span');
        text.textContent = uiText.text('workbench.sync-consent.recommended-collections');
        label.append(recommendation, text);
        body.append(label);
      }
      const error = document.createElement('p');
      error.className = 'settings-form-error';
      error.setAttribute('role', 'alert');
      error.hidden = true;
      body.append(error);
      const footer = document.createElement('footer');
      footer.className = 'mw-form__footer';
      const enable = document.createElement('button');
      const defer = document.createElement('button');
      const controls = [enable, defer, recommendation];
      const headers = { 'x-molis-sync-space': state.policy.spaceId };
      const choose = async (automatic: boolean) => {
        if (enable.disabled || signal.aborted) return;
        controls.forEach(control => control.disabled = true);
        error.hidden = true;
        try {
          if (automatic && recommendation.checked) {
            const fresh = await molisWorkRequest<ConsentStatus>(consentPath, { headers, signal, fallback: fallback() });
            if (signal.aborted) return;
            if (!fresh.available) throw new Error(fallback());
            if (fresh.device.automatic !== null) { dismiss(); return; }
            if (!fresh.policy.selections.length) {
              const selections = recommendedCollections(fresh.collections);
              if (selections.length) {
                const saved = await molisWorkRequest<ConsentStatus>('/api/sync/policy', {
                  method: 'PUT', headers, signal, body: { ...fresh.policy, selections }, fallback: fallback(),
                });
                if (signal.aborted) return;
                if (!saved.available) throw new Error(fallback());
              }
            }
          }
          const saved = await molisWorkRequest<ConsentStatus>('/api/sync/device', {
            method: 'PUT', headers, signal, body: { automatic }, fallback: fallback(),
          });
          if (signal.aborted) return;
          if (!saved.available) throw new Error(fallback());
          dismiss();
        } catch (failure) {
          if (!signal.aborted && sheet.isConnected) {
            error.textContent = failure instanceof Error ? failure.message : fallback();
            error.hidden = false;
          }
        } finally { controls.forEach(control => control.disabled = false); }
      };
      enable.type = defer.type = 'button';
      enable.className = 'mw-btn mw-btn--primary';
      enable.textContent = uiText.text('workbench.sync-consent.enable-auto-sync');
      enable.addEventListener('click', () => void choose(true));
      defer.className = 'mw-btn mw-btn--secondary';
      defer.textContent = uiText.text('workbench.sync-consent.not-now');
      defer.addEventListener('click', () => void choose(false));
      footer.append(enable, defer);
      sheet.addEventListener('cancel', event => { event.preventDefault(); void choose(false); });
      shell.append(header, body, footer);
      sheet.append(shell);
      document.body.append(sheet);
      sheet.showModal();
      defer.focus();
    } catch { /* The sync settings page offers diagnostics and retry; account use stays available. */ }
    finally { checking = false; }
  };
  return { dismiss, update };
}
