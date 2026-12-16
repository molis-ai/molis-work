interface SearchEngines {
  engines: { name: string; id: string }[];
  selected: string;
}
export function mount(root: HTMLElement) {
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
  let seq = 0;
  const setBusy = (on: boolean) => {
    root.querySelectorAll<HTMLButtonElement>("[data-web-search-use]").forEach((btn) => {
      btn.disabled = on;
      if (!on) btn.removeAttribute("aria-busy");
    });
  };
  root.addEventListener("click", async (event) => {
    const button = (event.target as Element).closest?.<HTMLButtonElement>("[data-web-search-use]");
    if (!button || !root.contains(button) || button.disabled) return;
    const id = button.dataset.webSearchUse,
      name = button.dataset.webSearchName || "",
      mine = ++seq;
    // Capture focus before disabling buttons: HTML focus fixup blurs a focused button the moment disabled becomes true.
    const hadFocus = document.activeElement === button;
    error.hidden = true;
    said.hidden = true;
    said.textContent = "";
    setBusy(true);
    button.setAttribute("aria-busy", "true");
    try {
      const view = await molisWorkRequest<{ default_source: string }>("/api/settings/web-search/default", {
        method: "POST",
        body: { source_id: id },
      });
      if (mine !== seq) return;
      root.dataset.webSearchDefault = view.default_source;
      root
        .querySelectorAll<HTMLElement>("[data-web-search-source]")
        .forEach((row) => row.classList.toggle("is-default", row.dataset.webSearchSource === view.default_source));
      root.querySelector<HTMLElement>("[data-web-search-broken]")!?.remove();
      said.hidden = false;
      said.textContent = globalThis.t.text("workbench.settings-web-search.switched", { name });
      const active = document.activeElement;
      if (
        hadFocus &&
        (!active || active === document.body || active === button) &&
        (!button.isConnected || getComputedStyle(button).display === "none")
      ) {
        said.tabIndex = -1;
        said.focus({ preventScroll: true });
      }
      const style = getComputedStyle(root),
        rawDur = style.getPropertyValue("--dur-hover").trim();
      const dur = rawDur.endsWith("ms") ? parseFloat(rawDur) : rawDur.endsWith("s") ? parseFloat(rawDur) * 1000 : 130;
      const easing = style.getPropertyValue("--ease-quint").trim() || "ease";
      root
        .querySelector('[data-web-search-source="' + CSS.escape(view.default_source) + '"] .mw-object-row__tile')
        ?.animate?.(
          matchMedia("(prefers-reduced-motion: reduce)").matches
            ? []
            : [{ transform: "scale(.92)" }, { transform: "scale(1)" }],
          { duration: dur, easing },
        );
    } catch (failure) {
      if (mine !== seq) return;
      error.hidden = false;
      molisWorkRequest.show(error, failure);
    } finally {
      if (mine === seq) setBusy(false);
    }
  });
}
