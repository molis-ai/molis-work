import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ConnectorConnectionView } from "@molis-ai/molis-work-contracts/services/connector-host";
import type { ArtifactDocumentSourceOffer } from "@molis-ai/molis-work-module-artifacts";

interface ImportSources {
  offered: ArtifactDocumentSourceOffer[];
  connections: ConnectorConnectionView[];
  sources?: Record<string, boolean>;
}

export function bindImportAccounts(dialog: HTMLDialogElement, url: string, request: () => UiRequest, changed: () => void, controls: () => void) {
  const source = dialog.querySelector<HTMLSelectElement>("[data-knowledge-import-source]")!;
  const account = dialog.querySelector<HTMLSelectElement>("[data-knowledge-import-connection]")!;
  const note = dialog.querySelector<HTMLElement>("[data-knowledge-import-connection-note]")!;
  const text = globalThis.t;
  let loaded: ImportSources | undefined, offer: ArtifactDocumentSourceOffer | undefined, pending = 0;
  let ready = false, refreshing = false;
  function lock(busy: boolean) {
    source.disabled = busy || refreshing || !loaded?.offered.length;
    account.disabled = busy || refreshing || !ready;
    const retry = note.querySelector?.<HTMLButtonElement>("[data-molis-failure-step='retry'], [data-knowledge-import-retry]");
    if (retry) retry.disabled = busy || refreshing;
  }

  function renderAccounts(keep: boolean) {
    const previous = account.value;
    const problem = offer?.problem, service = offer?.service_id;
    const rows = !loaded || !offer || problem ? [] : loaded.connections.filter(row => row.service_id === service && row.state === "connected");
    const choose = rows.length > 0 && (keep ? !rows.some(row => row.connection_id === previous) : rows.length > 1);
    const prompt = text.text("common.connection-slot.choose-account-connection");
    const options = rows.map(row => new Option(row.account_label && row.account_label !== row.display_name
      ? row.display_name + " (" + row.account_label + ")" : row.display_name, row.connection_id));
    account.replaceChildren(...(choose ? [new Option(prompt, ""), ...options] : options));
    if (keep && !choose && rows.length > 0) account.value = previous;
    ready = !!offer && !problem && rows.length > 0 && loaded?.sources?.[offer.source] !== false;
    refreshing = false;
    note.textContent = problem?.text_key ? text.text(problem.text_key)
      : !offer && loaded?.offered.length ? ""
      : problem || !offer || (rows.length && !ready) ? text.text("common.error.unavailable")
      : ready ? text.text("workbench.import.document-read-account-needs-read-access")
      : text.text("workbench.import.document-tool-not-connected-yet-connect-capabilities-connections");
    controls();
  }

  source.addEventListener("change", () => {
    if (source.disabled) return;
    offer = loaded?.offered.find(item => item.source === source.value);
    changed();
    renderAccounts(false);
  });
  account.addEventListener("change", () => { changed(); controls(); });

  async function refresh() {
    const ticket = ++pending;
    ready = false;
    refreshing = true;
    note.textContent = "";
    controls();
    try {
      const sources = await request()<ImportSources>(url);
      if (ticket !== pending) return;
      // A retry belongs to the same provider and account, even after a reorder or disconnect.
      const keep = loaded !== undefined;
      loaded = sources;
      const previous = offer;
      offer = keep ? sources.offered.find(row => previous && row.source === previous.source
        && row.plugin_id === previous.plugin_id && row.service_id === previous.service_id) : sources.offered[0];
      const options = sources.offered.map(row => new Option(globalThis.say.text(row.label_ref), row.source));
      if (!offer && options.length) options.unshift(new Option(text.text("workbench.import.choose-source"), ""));
      source.replaceChildren(...options);
      if (offer) source.value = offer.source;
      renderAccounts(keep);
    } catch (error) {
      if (ticket !== pending) return;
      refreshing = false;
      loaded = loaded && { ...loaded, offered: [] };
      const client = request(), fallback = text.text("workbench.import.connection-state-cannot-be-loaded");
      if (client.show) client.show(note, error, fallback, { retry: () => void refresh() });
      else note.textContent = client.text(error, fallback);
      if (!note.querySelector?.("[data-molis-failure-step='retry']")) {
        const retry = document.createElement("button");
        retry.type = "button";
        retry.className = "mw-btn mw-btn--secondary";
        retry.dataset.knowledgeImportRetry = "";
        retry.textContent = text.text("common.control.retry");
        retry.addEventListener("click", () => void refresh());
        note.append(" ", retry);
      }
      controls();
    }
  }

  function selection() {
    if (!ready || !offer || offer.source !== source.value || !account.value) return null;
    return { source: offer.source, connection_id: account.value };
  }
  return { refresh, selection, lock };
}
