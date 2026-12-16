import type { Shell } from "./initialization.js";

export function bindEvents(
  page: Pick<
    Shell,
    | "treePane"
    | "treeResizer"
    | "workspace"
    | "documents"
    | "projectMenus"
    | "desktopWorkSurfaces"
    | "navigation"
    | "desktopDirectoryPanels"
    | "editing"
    | "tabWorkspace"
    | "immersiveNavigation"
  >,
) {
  let resizeStartX = 0,
    resizeStartWidth = 0;
  const treeResizeBlocked = () =>
    document.body.classList.contains("immersive-workbench")
      ? matchMedia("(max-width: 600px)").matches
      : matchMedia("(max-width: 760px)").matches;
  const beginTreeResize = (clientX: number) => {
    resizeStartX = clientX;
    resizeStartWidth = page.treePane.getBoundingClientRect().width;
    page.treeResizer.classList.add("is-dragging");
    page.workspace.classList.add("is-tree-resizing");
  };
  const stopTreeResize = () => {
    page.treeResizer?.classList.remove("is-dragging");
    page.workspace.classList.remove("is-tree-resizing");
    page.documents.saveUiState();
  };
  if ("PointerEvent" in window) {
    page.treeResizer?.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || treeResizeBlocked()) return;
      event.preventDefault();
      beginTreeResize(event.clientX);
      const pointerId = event.pointerId;
      let dragging = true;
      try {
        page.treeResizer.setPointerCapture(pointerId);
      } catch {
        /* synthetic or non-capturable pointer */
      }
      const move = (moveEvent: PointerEvent) => {
        if (!dragging || moveEvent.pointerId !== pointerId) return;
        page.documents.setTreeWidth(resizeStartWidth + moveEvent.clientX - resizeStartX);
      };
      const end = (endEvent: PointerEvent) => {
        if (!dragging || (endEvent.pointerId !== undefined && endEvent.pointerId !== pointerId)) return;
        dragging = false;
        try {
          if (page.treeResizer.hasPointerCapture(pointerId)) page.treeResizer.releasePointerCapture(pointerId);
        } catch {
          /* already released */
        }
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", end);
        window.removeEventListener("pointercancel", end);
        page.treeResizer.removeEventListener("lostpointercapture", end);
        stopTreeResize();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", end);
      window.addEventListener("pointercancel", end);
      page.treeResizer.addEventListener("lostpointercapture", end);
    });
  } else {
    page.treeResizer?.addEventListener("mousedown", (event) => {
      if (event.button !== 0 || treeResizeBlocked()) return;
      event.preventDefault();
      beginTreeResize(event.clientX);
      const move = (moveEvent: MouseEvent) => page.documents.setTreeWidth(resizeStartWidth + moveEvent.clientX - resizeStartX);
      const end = () => {
        window.removeEventListener("mousemove", move);
        window.removeEventListener("mouseup", end);
        if (page.treeResizer.classList.contains("is-dragging")) stopTreeResize();
      };
      window.addEventListener("mousemove", move);
      window.addEventListener("mouseup", end);
    });
  }
  page.treeResizer?.addEventListener("dblclick", () => page.documents.setTreeWidth(innerWidth <= 1050 ? 220 : 240));
  page.treeResizer?.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    page.documents.setTreeWidth(page.treePane.getBoundingClientRect().width + (event.key === "ArrowRight" ? 16 : -16));
  });

  document.addEventListener("click", async (event) => {
    const target = (event.target as HTMLElement)?.nodeType === 1 ? event.target : null;
    if (!target) return;
    const activeProjectMenu = (target as HTMLElement).closest<HTMLDetailsElement>("[data-project-menu]");
    page.projectMenus.forEach((menu) => {
      if (menu.open && menu !== activeProjectMenu) menu.open = false;
    });
    const surfaceLink = (target as HTMLElement).closest<HTMLElement>("[data-work-surface-link]");
    if (surfaceLink) {
      page.documents.saveUiState();
      const surface = surfaceLink.dataset.workSurfaceLink || "";
      if (surface && page.desktopWorkSurfaces.some((candidate) => candidate.dataset.workSurface === surface)) {
        event.preventDefault();
        page.navigation.setDesktopDirectory("root", true, false, surfaceLink);
        if (!page.navigation.openDirectorySurface(surface, undefined, undefined, event))
          page.navigation.setDesktopWorkSurface(surface, true, true);
      }
      return;
    }
    const surfaceOpen = (target as HTMLElement).closest<HTMLElement>("[data-work-surface-open]");
    if (surfaceOpen) {
      const surface = surfaceOpen.dataset.workSurfaceOpen || "";
      if (surface) page.navigation.openSurfaceEntry(surface, surfaceOpen, event);
      return;
    }
    const directoryOpen = (target as HTMLElement).closest<HTMLElement>("[data-directory-open]");
    if (directoryOpen && page.desktopDirectoryPanels.length) {
      if (directoryOpen.tagName === "A" && (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1)) return;
      event.preventDefault();
      // Settings opened from the bar show their sections on a phone, as a plugin with a list does when switched to.
      if (directoryOpen.closest<HTMLElement>("[data-dock]") && matchMedia("(max-width: 760px)").matches) page.editing.setMobileView("tree");
      const nextDirectory = directoryOpen.dataset.directoryOpen || "root";
      page.navigation.setDesktopDirectory(nextDirectory, true, true, directoryOpen);
      if (nextDirectory === "settings" || nextDirectory === "project-settings") page.tabWorkspace?.setExclusive(nextDirectory);
      if (directoryOpen.closest<HTMLElement>(".immersive-titlebar")) page.immersiveNavigation?.showDirectory();
      return;
    }
    if ((target as HTMLElement).closest<HTMLElement>("[data-directory-back]") && page.desktopDirectoryPanels.length) {
      page.navigation.setDesktopDirectory("root");
      if (!page.navigation.openWorkbenchSurface("home")) page.navigation.setDesktopWorkSurface("home");
      return;
    }
    if ((target as HTMLElement).closest<HTMLElement>("[data-directory-toggle]")) {
      if (page.immersiveNavigation) {
        page.immersiveNavigation.hideDirectory();
        return;
      }
      page.documents.setDirectoryCollapsed(!page.workspace.classList.contains("is-directory-collapsed"));
      return;
    }
    const sectionLink = (target as HTMLElement).closest<HTMLAnchorElement>('a[href^="#"]');
    if (sectionLink) {
      const targetId = sectionLink.getAttribute("href")?.slice(1);
      const targetElement = targetId ? document.getElementById(targetId) : null;
      if (targetId && targetElement) {
        event.preventDefault();
        history.replaceState(null, "", "#" + targetId);
        const deepLinkScrollTarget = page.documents.revealDeepLinkTarget(targetElement);
        requestAnimationFrame(() =>
          deepLinkScrollTarget.scrollIntoView({
            behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
            block: "start",
          }),
        );
        return;
      }
    }
    const copy = (target as HTMLElement).closest<HTMLElement>("[data-copy-value]");
    if (copy) {
      if (
        !(await window.molisCopy?.(copy, copy.dataset.copyValue!, {
          done: globalThis.t.text("workbench.events-secondary.copied"),
          failed: globalThis.t.text("workbench.events-secondary.could-not-copy"),
        }))
      )
        page.editing.showToast(globalThis.t.text("workbench.events-secondary.clipboard-unavailable-copy-manually"), true);
      return;
    }
  });
}
