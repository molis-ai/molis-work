import { escapeHtml as e, renderButton, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SurfaceDisplayCorrection, SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { surfaceCorrectionWord } from "./project-home-render.js";
import { hasCorrectionScope, restoreObject, restorePosition, type CorrectionControls, type CorrectionRender } from "./project-correction-render.js";

export function createPositionCorrections(root: HTMLElement, ports: {
  send(input: SurfaceDisplayCorrection, signal: AbortSignal): Promise<unknown>;
  changed(): void;
  note(message: string): void;
  defaults?: boolean;
  headerOnly?: boolean;
}) {
  const doc = root.ownerDocument, controls: CorrectionControls = new Map();
  let recovery: SurfaceDisplayCorrection["subject"], position: SurfaceHomeDisplay["position"];
  let task: AbortController | undefined, valid = false;
  let prompt: { dialog: HTMLDialogElement; revision: string; anchor: HTMLElement } | undefined;
  let focusAfter: { anchor: HTMLElement; selector: string } | undefined;
  const resetFocus = ".surface-correction-default summary";
  function dismiss() {
    const current = prompt;
    prompt = undefined;
    current?.dialog.close(); current?.dialog.remove();
  }
  function suspend() { valid = false; task?.abort(); task = undefined; dismiss(); }
  function clear() { suspend(); controls.clear(); recovery = position = focusAfter = undefined; }
  function rendering(data: SurfaceHomeDisplay): CorrectionRender {
    if (prompt && (!data.position?.forms.length || data.position.kind !== position?.kind || data.corrections_revision !== prompt.revision)) {
      focusAfter = { anchor: prompt.anchor, selector: resetFocus };
      dismiss();
    }
    position = data.position; valid = true;
    return { controls, recovery: data.object_restore_available ? recovery : undefined, defaults: ports.defaults, headerOnly: ports.headerOnly };
  }
  function afterPaint() {
    const focus = focusAfter;
    if (!focus) return;
    const next = root.querySelector<HTMLElement>(focus.selector) ?? root.querySelector<HTMLElement>(resetFocus);
    if (!next && recovery) return; // A discussion batch may precede the exact recovery read.
    focusAfter = undefined;
    if (doc.activeElement === focus.anchor || doc.activeElement === doc.body) next?.focus({ preventScroll: true });
  }
  async function apply(input: SurfaceDisplayCorrection, anchor: HTMLElement, row: string | null) {
    if (!valid || task) return;
    const work = task = new AbortController();
    try {
      await ports.send(input, work.signal);
      if (work.signal.aborted || task !== work) return;
      if (input.correction === "remove" && position?.kind !== "home") recovery = input.subject;
      else if (input.correction === "reset") recovery = undefined;
      const selector = input.correction === "remove" && recovery ? '[data-presentation-action="' + restoreObject + '"]'
        : row ? '[data-home-row="' + CSS.escape(row) + '"] .mw-presentation__more summary' : resetFocus;
      focusAfter = { anchor, selector };
      ports.note(surfaceCorrectionWord("saved"));
    } catch {
      if (work.signal.aborted || task !== work) return;
      recovery = undefined;
      ports.note(surfaceCorrectionWord("failed"));
    } finally {
      if (task === work) {
        task = undefined; valid = false;
        ports.changed();
      }
    }
  }
  function confirm(input: SurfaceDisplayCorrection, anchor: HTMLElement) {
    if (!hasCorrectionScope(position)) return;
    dismiss();
    const dialog = doc.createElement("dialog");
    const current = prompt = { dialog, revision: input.expected_revision ?? "", anchor };
    dialog.className = "mw-dialog home-peek";
    dialog.dataset.positionDialog = "";
    const label = surfaceCorrectionWord("confirm-reset");
    dialog.setAttribute("aria-label", label);
    dialog.innerHTML = '<div class="mw-dialog__shell"><h2>' + e(label) + '</h2><p>' + e(surfaceCorrectionWord(position.kind)) + '</p>'
      + renderButton({ label: uiText.text("common.control.cancel"), variant: "secondary", attrs: { "data-position-reset": "cancel" } })
      + renderButton({ label: uiText.text("workbench.position.confirm"), variant: "primary", attrs: { "data-position-reset": "confirm" } }) + "</div>";
    (root.parentElement ?? doc.body).append(dialog);
    dialog.addEventListener("close", () => {
      dialog.remove(); if (prompt === current) prompt = undefined;
      if (valid && anchor.checkVisibility() && (doc.activeElement === doc.body || doc.activeElement === anchor)) anchor.focus({ preventScroll: true });
    });
    dialog.addEventListener("click", event => {
      const choice = (event.target as Element)?.closest<HTMLElement>("[data-position-reset]")?.dataset.positionReset;
      if (!event.isTrusted || !choice || prompt !== current) return;
      dismiss();
      if (choice === "confirm") void apply(input, anchor, null);
    });
    dialog.showModal();
    dialog.querySelector("button")?.focus({ preventScroll: true });
  }
  return { rendering, afterPaint, clear, suspend, recovery: () => recovery,
    handle(key: string, hit: HTMLElement, event: Event) {
      const input = controls.get(key);
      if (!input) return false;
      if (!event.isTrusted || !valid || task) return true;
      const menu = hit.closest<HTMLDetailsElement>("details");
      const anchor = menu?.querySelector<HTMLElement>("summary") ?? hit;
      if (menu) { menu.open = false; anchor.focus({ preventScroll: true }); }
      if (key === restorePosition) confirm(input, anchor);
      else void apply(input, anchor, hit.closest<HTMLElement>("[data-home-row]")?.dataset.homeRow ?? null);
      return true;
    },
  };
}
