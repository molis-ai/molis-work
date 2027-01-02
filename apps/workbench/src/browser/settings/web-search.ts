import type { WebSearchSettingsView } from "@molis-ai/molis-work-contracts/services/web-search";
import { webSearchSourceLabel } from "../../scripts/settings-helpers.js";

interface SearchEngines {
  engines: { name: string; id: string }[];
  selected: string;
}
/** The sentences for web search are part of the connections page, which mounts them again each time it is read again. */
export function mount(root: HTMLElement | null, connected: (id: string, service: string, message: string) => Promise<void>) {
  if (!root || root.dataset.webSearchBound) return;
  root.dataset.webSearchBound = "1";
  const said = root.querySelector<HTMLElement>("[data-web-search-said]")!,
    error = root.querySelector<HTMLElement>("[data-web-search-error]")!;
  const select = root.querySelector<HTMLSelectElement>("[data-browser-search-engine]")!;
  const engineError = root.querySelector<HTMLElement>("[data-search-engine-error]")!;
  let savedEngine = "";
  const engineFailed = (failure: unknown) => {
    engineError.hidden = false;
    molisWorkRequest.show(engineError, failure);
  };
  if (select) {
    molisWorkRequest<SearchEngines>("/api/browser/search-engine")
      .then((view) => {
        for (const engine of view.engines) select.add(new Option(engine.name, engine.id));
        savedEngine = view.selected || "";
        select.value = savedEngine;
        select.disabled = false;
      })
      .catch(engineFailed);
    select.addEventListener("change", async () => {
      select.disabled = true;
      engineError.hidden = true;
      try {
        const view = await molisWorkRequest<SearchEngines>("/api/browser/search-engine", {
          method: "POST",
          body: { engine: select.value },
        });
        savedEngine = view.selected;
      } catch (failure) {
        engineFailed(failure);
      } finally {
        select.value = savedEngine;
        select.disabled = false;
      }
    });
  }
  const pick = root.querySelector<HTMLSelectElement>("[data-web-search-pick]");
  if (!pick) return;
  let saved = pick.value;
  const forms = [...root.querySelectorAll<HTMLFormElement>("[data-web-search-key]")];
  const say = (message: string) => {
    said.hidden = !message;
    said.textContent = message;
  };
  const use = async (id: string) => {
    const view = await molisWorkRequest<WebSearchSettingsView>("/api/settings/web-search/default", { method: "POST", body: { source_id: id } });
    // The Host reads the current choice after saving. A newer choice may already have reached it.
    const current = view.sources.find(source => source.is_default);
    saved = current?.source_id ?? "";
    root.dataset.webSearchDefault = view.default_source;
    const name = current ? webSearchSourceLabel(current, globalThis.t.text) : globalThis.t.text("workbench.connection-lines.source-gone");
    // A service with no account becomes one or more accounts, and can go back again in another window.
    const options = view.sources.map(source => {
      const option = new Option(webSearchSourceLabel(source, globalThis.t.text), source.source_id);
      option.dataset.state = source.state;
      if (source.service_id) option.dataset.service = source.service_id;
      option.disabled = source.kind === "service" && !forms.some(form => form.dataset.webSearchKey === source.service_id);
      return option;
    });
    if (!current) {
      const gone = new Option(name, "");
      gone.disabled = true;
      options.unshift(gone);
    }
    pick.replaceChildren(...options);
    root.querySelector(".connection-say.is-needed")?.remove();
    const message = !current || view.default_unusable
      ? globalThis.t.text("workbench.connection-lines.search-stopped")
      : globalThis.t.text("workbench.connection-lines.search-now", { source: name });
    say(message);
    return message;
  };
  const attempt = async (run: () => Promise<unknown>) => {
    pick.disabled = true;
    error.hidden = true;
    say("");
    try {
      await run();
    } catch (failure) {
      error.hidden = false;
      molisWorkRequest.show(error, failure);
    } finally {
      pick.value = saved;
      pick.disabled = false;
    }
  };
  pick.addEventListener("change", () => {
    if (pick.disabled) return;
    const option = pick.selectedOptions[0]!;
    const form = option.dataset.state === "not_connected" ? forms.find((entry) => entry.dataset.webSearchKey === option.dataset.service) : undefined;
    for (const entry of forms) entry.hidden = entry !== form;
    if (!form) return void attempt(() => use(option.value));
    // Searches keep the source they have until this one has a key that works.
    error.hidden = true;
    say("");
    form.querySelector("input")!.focus();
  });
  for (const form of forms)
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      if (pick.disabled || form.hidden) return;
      const key = form.querySelector("input")!, service = form.dataset.webSearchKey!, name = form.dataset.serviceTitle!;
      const option = [...pick.options].find((entry) => entry.dataset.service === service && entry.dataset.state === "not_connected");
      if (!option) return;
      // Saving this key creates an account. Another submit must not create a second one.
      const submit = form.querySelector("button")!;
      submit.disabled = true;
      key.readOnly = true;
      void attempt(async () => {
        const made = await molisWorkRequest<{ connection: { connection_id: string } }>("/api/settings/connectors/connections", {
          method: "POST",
          body: { service_id: service, generation: form.dataset.serviceGeneration, display_name: name, token: key.value.trim() },
        });
        key.value = "";
        form.hidden = true;
        option.value = made.connection.connection_id;
        option.dataset.state = "ready";
        let message;
        try { message = await use(option.value); }
        catch (failure) {
          // The account already exists. A missing reply cannot tell us which source was selected.
          say(globalThis.t.text("workbench.connection-lines.search-key-saved", { source: name }));
          throw failure;
        }
        // The key made a new account: the page is read again so that it has its line.
        await connected(option.value, service, message);
      }).finally(() => {
        key.readOnly = false;
        submit.disabled = false;
      });
    });
}
