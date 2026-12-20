import { frameLayout } from "./over-frame.js";
import type { FrameScope, FrameUp } from "./types.js";

/** Says when a modal dialog opens or closes in the child (VUX-29): its frame alone cannot set aside the page around it. */
export function childModal(port: MessagePort, scope: FrameScope): void {
  let open = false;
  let disconnectWatch: MutationObserver | null = null;
  const stopWatch = () => { disconnectWatch?.disconnect(); disconnectWatch = null; };
  const report = () => {
    const now = document.querySelector("dialog:modal") !== null;
    if (now !== open) {
      open = now;
      port.postMessage({ type: "modal", open } satisfies FrameUp);
      if (open && !disconnectWatch) {
        // Temporary observer active ONLY while a modal dialog is open, to catch `dialog.remove()` without `.close()`.
        disconnectWatch = new MutationObserver(report);
        disconnectWatch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["open"] });
      } else if (!open) {
        stopWatch();
      }
    }
  };
  const scheduleReport = () => queueMicrotask(() => queueMicrotask(report));
  const proto = HTMLDialogElement.prototype;
  const nativeShowModal = proto.showModal;
  const nativeClose = proto.close;
  proto.showModal = function showModalPatched() {
    nativeShowModal.call(this);
    // Run after same-turn attribute MutationObservers (e.g. data-assistant-context) so context arrives before modal cover layout.
    scheduleReport();
  };
  proto.close = function closePatched(returnValue?: string) {
    if (arguments.length > 0) nativeClose.call(this, returnValue);
    else nativeClose.call(this);
    scheduleReport();
  };
  const onClose = () => queueMicrotask(report);
  document.addEventListener("close", onClose, true);
  // A page can open its dialog while the frame is still loading its scripts.
  report();
  scope.own(() => {
    proto.showModal = nativeShowModal;
    proto.close = nativeClose;
    document.removeEventListener("close", onClose, true);
    stopWatch();
  });
}

/**
 * While the child shows a modal dialog, everything outside its frame's line of ancestors is inert, as showModal() leaves the
 * rest of one document: Tab cannot walk out of the dialog into the workbench behind it. The workbench around the frame is also
 * covered with the backdrop colour of a dialog (`--scrim`), with a hole where the frame is (its dialog dims its own page), so it
 * looks as unavailable as it is. Only what it set inert and laid over is let go, when the dialog closes, the frame is hidden or
 * the page goes.
 */
export function pageModal(scope: FrameScope, frame: HTMLIFrameElement, visible: () => boolean) {
  let open = false;
  let aside: HTMLElement[] = [], parents: HTMLElement[] = [], cover: HTMLElement | null = null;
  let dimmed: Element | null = null;
  let parentWatch: MutationObserver | null = null;
  const stopParentWatch = () => { parentWatch?.disconnect(); parentWatch = null; };
  const ancestors = (): HTMLElement[] | null => {
    const list: HTMLElement[] = [];
    let node: HTMLElement | null = frame;
    for (; node && node !== document.body; node = node.parentElement) list.push(node);
    return node === document.body ? list : null;
  };
  const sameParents = (nodes: HTMLElement[]) =>
    nodes.length === parents.length && nodes.every((node, at) => node === parents[at]);
  const clearAside = () => {
    for (const element of aside) element.inert = false;
    aside = [];
    parents = [];
    dimmed?.removeAttribute("data-page-dialog");
    dimmed = null;
  };
  const applyAside = (nodes: HTMLElement[]) => {
    // The page dims its whole frame: the sheet's rounding and its fade at the foot step aside meanwhile (styles/workbench-frame.ts).
    dimmed = frame.closest("[data-work-surface]");
    dimmed?.setAttribute("data-page-dialog", "");
    parents = nodes;
    for (const node of nodes) {
      for (const sibling of node.parentElement?.children ?? []) {
        if (sibling !== node && sibling !== cover && sibling instanceof HTMLElement && !sibling.inert) {
          sibling.inert = true;
          aside.push(sibling);
        }
      }
    }
  };
  const watchParents = (nodes: HTMLElement[]) => {
    stopParentWatch();
    if (!cover) return;
    // Watch childList changes along the active ancestor containers so reparenting a visible frame
    // via moveBefore/insertBefore refreshes the inert set immediately without waiting on appearance.ts.
    const observer = new MutationObserver(() => {
      if (!cover) return;
      if (refreshAside()) schedule();
    });
    const observed = new Set<HTMLElement>();
    for (const node of nodes) {
      const parent = node.parentElement;
      if (parent && !observed.has(parent)) {
        observed.add(parent);
        observer.observe(parent, { childList: true });
      }
    }
    parentWatch = observer;
  };
  const refreshAside = (): boolean => {
    if (!open || !cover) return false;
    if (!visible()) { release(); return false; }
    const nodes = ancestors();
    if (!nodes) { release(); return false; }
    if (sameParents(nodes)) return false;
    clearAside();
    applyAside(nodes);
    watchParents(nodes);
    return true;
  };
  let box = "";
  const position = () => {
    if (!cover) return;
    const { left, top, right, bottom } = frame.getBoundingClientRect();
    const x = Math.max(0, left), y = Math.max(0, top);
    const now = `"above above above" ${y}px "left . right" ${Math.max(0, bottom - y)}px "below below below" auto / ${x}px ${Math.max(0, right - x)}px auto`;
    if (now !== box) cover.style.gridTemplate = box = now;
  };
  const follow = () => {
    if (!cover) return;
    refreshAside();
    position();
  };
  const schedule = frameLayout(scope, { get size() { return cover ? 1 : 0; } }, {
    anchors: () => (cover ? [frame] : []),
    measure: follow,
  });
  const release = () => { stopParentWatch(); clearAside(); cover?.remove(); cover = null; box = ""; schedule(); };
  /** A popover is in the top layer, so no stacking order of the workbench can put anything above it; it follows the frame's box. */
  const lay = (nodes: HTMLElement[]) => {
    const shade = cover = Object.assign(document.createElement("div"), { className: "mw-modal-cover", popover: "manual" });
    // A hole cut with clip-path still swallows wheel scrolling in a nested dialog. Only the four
    // strips outside the frame may intercept input, including while the frame moves or resizes.
    for (const area of ["above", "left", "right", "below"]) {
      const strip = document.createElement("div");
      strip.style.gridArea = area;
      shade.append(strip);
    }
    document.body.append(shade); shade.showPopover();
    watchParents(nodes);
    box = "";
    position();
    schedule();
  };
  scope.own(release);
  // The frame can be behind a preview while its surface stays visible. Use the same visibility as its page reads.
  const sync = (shown: boolean) => {
    if (!open || !shown) return release();
    const nodes = ancestors();
    if (!nodes) return release();
    if (cover) {
      if (sameParents(nodes)) return;
      clearAside();
      applyAside(nodes);
      watchParents(nodes);
      schedule();
      return;
    }
    applyAside(nodes);
    lay(nodes);
  };
  return {
    sync,
    report(value: unknown) {
      open = value === true;
      sync(visible());
    },
  };
}
