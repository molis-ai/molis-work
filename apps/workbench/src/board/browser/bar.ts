(() => {
  const stage = document.querySelector<HTMLElement>("[data-catalog-bar]");
  if (!stage) return;
  const toggle = stage.querySelector<HTMLElement>("[data-plugin-picker-toggle]");
  const popover = stage.querySelector<HTMLElement>("[data-plugin-picker-popover]");
  // The composer is its first screen only (nothing is sent from the board): typing just wakes the send button.
  const input = stage.querySelector<HTMLTextAreaElement>("[data-assistant-composer] .mw-composer__input");
  const send = stage.querySelector<HTMLButtonElement>("[data-assistant-composer] [data-composer-send]");
  const setPicker = (open: boolean) => {
    if (!toggle || !popover) return;
    popover.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
  };
  toggle?.addEventListener("click", () => setPicker(popover!.hidden));
  input?.addEventListener("input", () => {
    if (send) send.disabled = !input.value.trim();
  });
  stage.addEventListener("click", (event) => {
    // The switcher's buttons answer here the way the workbench's do (the specimen holds no project, so nothing is kept).
    const toggle = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-plugin-toggle]");
    if (toggle && !toggle.disabled) {
      const tile = toggle.closest(".plugin-rail-tile");
      const adding = toggle.dataset.state === "available";
      tile!.classList.toggle("is-available", !adding);
      toggle.dataset.state = adding ? "added" : "available";
      toggle.classList.toggle("mw-btn--primary", !adding);
      toggle.classList.toggle("mw-btn--secondary", adding);
      return;
    }
  });
  document.addEventListener("click", (event) => {
    if (!stage.contains(event.target as Node)) {
      setPicker(false);
      stage.querySelectorAll<HTMLElement>("details[open]").forEach((node) => node.removeAttribute("open"));
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    if (popover && !popover.hidden) {
      setPicker(false);
      toggle?.focus();
    }
    stage.querySelectorAll<HTMLElement>("details[open]").forEach((node) => {
      node.removeAttribute("open");
      node.querySelector<HTMLElement>("summary")?.focus();
    });
  });
})();
