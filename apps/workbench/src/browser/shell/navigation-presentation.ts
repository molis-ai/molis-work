/** Headings of the stage's list pages, and the menus that close once something in them is chosen. */
export const bindNavigation = () => {
  // Plugin list pages draw their heading from the surface's own label (craft-finish, "Plugin list pages").
  // The label is set once on the shell, so a plugin that re-renders its list keeps the heading.
  const titleStages = () =>
    document.querySelectorAll<HTMLElement>(".plugin-stage-shell[data-work-surface-label]").forEach((shell) => {
      const title = JSON.stringify(shell.dataset.workSurfaceLabel || "");
      if (shell.style.getPropertyValue("--stage-title") !== title) shell.style.setProperty("--stage-title", title);
      const desc = JSON.stringify(shell.dataset.workSurfaceDescription || "");
      if (shell.style.getPropertyValue("--stage-desc") !== desc) shell.style.setProperty("--stage-desc", desc);
    });
  titleStages();
  const stageHost = document.querySelector<HTMLElement>(".immersive-plugin-stage");
  if (stageHost) new MutationObserver(titleStages).observe(stageHost, { childList: true });
  const dismiss = (event: MouseEvent) => {
    // A plugin menu marked data-closes-on-choice also closes once something in it is chosen. Escape and a press outside close it as every
    // floating details closes (design-system browser/floating-details.ts).
    // The path is taken at dispatch, so a row that re-rendered under the click still counts as inside its menu.
    const path =
      typeof event.composedPath === "function" ? event.composedPath().filter((node) => (node as HTMLElement).nodeType === 1) : [];
    const along = (selector: string) =>
      path.some((node) => (node as HTMLElement).matches(selector)) ||
      Boolean((event.target as HTMLElement)?.nodeType === 1 && (event.target as HTMLElement).closest<HTMLElement>(selector));
    for (const menu of document.querySelectorAll<HTMLDetailsElement>("[data-closes-on-choice][open]")) {
      const inside = path.includes(menu) || menu.contains(event.target as HTMLElement);
      if (inside && along("a, button") && !along("summary")) menu.open = false;
    }
  };
  document.addEventListener("click", dismiss);
};
