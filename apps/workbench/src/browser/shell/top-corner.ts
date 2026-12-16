import type { DockHost } from "./ports.js";

/**
 * The top strip's first place, 「项目 › 项目主页」 (specs/screen-polish §4「底栏第十三版」第 1 条; mock helm.html, screen 34). A part
 * of DOCK_SCRIPT (navigation-presentation.ts), so it shares that script's `dock`, `projectId`, `host`, `railItem` and `setPicker`.
 *
 * The place always opens its list: the projects on the left, the chosen project's pages on the right. Looking changes nothing (a
 * project pressed on the left only shows its pages); choosing a page goes there. The current project's home opens as the home's
 * tab; another project's is that project's address. While the project home is the page that shows, the place is its tab (the
 * strip's script lights it, `paintCorner`).
 */
export function createCorner(
  dock: HTMLElement,
  projectId: string,
  host: DockHost,
  railItem: (id: string) => HTMLElement | null,
  setPicker: (open: boolean) => void,
) {
  const corner = dock.querySelector<HTMLElement>("[data-top-corner]")!;
  const cornerToggle = corner?.querySelector<HTMLElement>("[data-top-corner-toggle]");
  const cornerList = corner?.querySelector<HTMLElement>("[data-top-corner-list]");
  const showPages = (id: string) => {
    corner
      .querySelectorAll<HTMLElement>("[data-corner-project]")
      .forEach((row) => row.setAttribute("aria-pressed", String(row.dataset.cornerProject === id)));
    corner.querySelectorAll<HTMLElement>("[data-corner-pages]").forEach((group) => {
      group.hidden = group.dataset.cornerPages !== id;
    });
  };
  const setCorner = (open: boolean) => {
    if (!cornerList || !cornerToggle || cornerList.hidden === !open) return;
    if (open) {
      setPicker(false);
      showPages(projectId);
    }
    cornerList.hidden = !open;
    dock.toggleAttribute("data-corner-open", Boolean(open));
    cornerToggle.setAttribute("aria-expanded", String(open));
    if (open) cornerList.querySelector<HTMLElement>("[data-corner-pages]:not([hidden]) .top-corner-page")?.focus();
  };
  // Lit as the project home's tab while that page shows, and the home is the lit row of its list; under a cover (settings, the
  // market) nothing below is current.
  const paintCorner = (on: boolean, ear: boolean) => {
    if (!cornerToggle) return;
    const home = corner.querySelector<HTMLElement>("[data-corner-home]");
    for (const node of [cornerToggle, home])
      if (node) {
        if (on) node.setAttribute("aria-current", "page");
        else node.removeAttribute("aria-current");
      }
    cornerToggle.toggleAttribute("data-ear", Boolean(on && ear));
  };
  corner?.addEventListener("click", (event) => {
    const target = (event.target as HTMLElement)?.nodeType === 1 ? event.target : null;
    if (!target) return;
    if ((target as HTMLElement).closest<HTMLElement>("[data-top-corner-toggle]")) {
      setCorner(cornerList?.hidden !== false);
      return;
    }
    const project = (target as HTMLElement).closest<HTMLElement>("[data-corner-project]");
    if (project) {
      showPages(project.dataset.cornerProject!);
      return;
    }
    if ((target as HTMLElement).closest<HTMLElement>("[data-corner-home]")) {
      setCorner(false);
      host.open?.("home", railItem("home"));
      return;
    }
    // A link (another project's home, the projects page, Personal Space) goes there; the list closes behind it.
    if ((target as HTMLElement).closest<HTMLAnchorElement>("a[href]")) setCorner(false);
  });
  document.addEventListener("click", (event) => {
    const inside =
      (typeof event.composedPath === "function" && event.composedPath().includes(corner)) ||
      ((event.target as HTMLElement)?.nodeType === 1 && corner.contains(event.target as HTMLElement));
    if (cornerList && !cornerList.hidden && !inside) setCorner(false);
  });
  document.addEventListener("molis-work:place-changed", () => setCorner(false));
  addEventListener("molis:surface-interaction", () => setCorner(false));
  addEventListener("blur", () => setCorner(false));
  document.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (!cornerList || cornerList.hidden || event.defaultPrevented) return;
    if (event.key === "Escape") {
      event.preventDefault();
      setCorner(false);
      cornerToggle?.focus();
      return;
    }
    if (!cornerList.contains(document.activeElement)) return;
    const inInput = document.activeElement!.tagName === "INPUT" || document.activeElement!.tagName === "TEXTAREA";
    const col = document.activeElement!.closest<HTMLElement>(".top-corner-projects,.top-corner-right");
    if (!col) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const rows = [
        ...col.querySelectorAll<HTMLButtonElement>("button:not([hidden]):not([disabled]),a[href]:not([hidden]),input:not([hidden])"),
      ].filter((node) => !node.closest<HTMLElement>("[hidden]"));
      const at = rows.indexOf(document.activeElement as HTMLButtonElement);
      const next = rows[at + (event.key === "ArrowDown" ? 1 : -1)];
      if (next) {
        event.preventDefault();
        next.focus();
      }
    } else if (!inInput && event.key === "ArrowRight" && col.classList.contains("top-corner-projects")) {
      const id = (document.activeElement as HTMLElement).dataset.cornerProject;
      if (id) showPages(id);
      const first = cornerList.querySelector<HTMLElement>(
        "[data-corner-pages]:not([hidden]) [data-mainline-search], [data-corner-pages]:not([hidden]) .top-corner-page",
      );
      if (first) {
        event.preventDefault();
        first.focus();
      }
    } else if (!inInput && event.key === "ArrowLeft" && col.classList.contains("top-corner-right")) {
      const active =
        cornerList.querySelector<HTMLElement>('[data-corner-project][aria-pressed="true"]') ||
        cornerList.querySelector<HTMLElement>("[data-corner-project]");
      if (active) {
        event.preventDefault();
        active.focus();
      }
    }
  });

  return { setCorner, paintCorner };
}
