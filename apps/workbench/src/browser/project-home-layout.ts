import type { FormKind } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { HomeLayout, HomeLayoutState } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { afterPress } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { blockKey, editLayout, homeBlocks, homeButton, layoutWord, rowOverridesOf, type LayoutEdit } from "./project-home-render.js";

type Request = { change: "save"; layout: HomeLayout } | { change: "read" | "undo" | "reset" };
type Step = { kind: "edit"; edit: LayoutEdit; block?: string; focus?: string } | { kind: "reset" | "undo" | "done" };

interface EditorHost {
  current(): SurfaceHomeDisplay | null;
  replace(display: SurfaceHomeDisplay): void;
  request(change: Request, signal: AbortSignal): Promise<HomeLayoutState>;
  reading(): boolean;
  visible(): boolean;
  sync(): Promise<void>;
  unsafeError(error: unknown): boolean;
  readFailed(error: unknown): void;
  drop(): void;
  paint(): void;
  write(): void;
}

function handleLayoutActionKey(
  key: string, host: { write(): void }, arrange: (verb: "undo" | "reset") => void, edit: (change: LayoutEdit, focus?: string) => void,
): void {
  const parts = key.split(":"), verb = parts[1];
  if (verb === "undo" || verb === "reset") return arrange(verb);
  if (verb === "ask-assistant") { host.write(); return; }
  if (verb === "row-reset-hidden") return edit({ kind: "row-reset-hidden" });
  if (verb === "row-hide" && parts[2] && parts[3]) return edit({ kind: "row-hide", subject: { kind: decodeURIComponent(parts[2]), id: decodeURIComponent(parts[3]) } });
  if (verb === "row-restore" && parts[2] && parts[3]) return edit({ kind: "row-restore", subject: { kind: decodeURIComponent(parts[2]), id: decodeURIComponent(parts[3]) } });
  if (verb === "row-form" && parts[2] && parts[3] && parts[4]) return edit({ kind: "row-form", form: parts[2] as FormKind, subject: { kind: decodeURIComponent(parts[3]), id: decodeURIComponent(parts[4]) } });
  const index = Number(parts[2]);
  if (verb === "add-text") return edit({ kind: "add-text", block_id: crypto.randomUUID() }, "[data-home-layout-title]");
  if (verb === "move-up" || verb === "move-down") return edit({ kind: "move", index, by: verb === "move-up" ? -1 : 1 }, `[data-home-control="layout:${verb}:${verb === "move-up" ? index - 1 : index + 1}"]`);
  if (verb === "toggle") return edit({ kind: "toggle", index }, `[data-home-control="layout:toggle:${index}"]`);
  if (verb === "remove") return edit({ kind: "remove", index });
}

function handleHomeLayoutInputChange(event: Event, adjusting: boolean, edit: (change: LayoutEdit) => void): void {
  const target = event.target;
  if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) || !adjusting) return;
  const { homeLayoutStyle: style, homeLayoutCount: count, homeLayoutTitle: title, homeLayoutBody: body } = target.dataset;
  if (style !== undefined) edit({ kind: "style", index: Number(style), style: target.value as "row" | "card" | "" });
  else if (count !== undefined) {
    const value = target.value.trim() === "" ? null : Number(target.value);
    if (value === null || Number.isSafeInteger(value) && value >= 1) edit({ kind: "count", index: Number(count), count: value });
  } else if (title !== undefined) edit({ kind: "text", index: Number(title), field: "title", value: target.value });
  else if (body !== undefined) edit({ kind: "text", index: Number(body), field: "body", value: target.value });
}

/** Rebase each edit on the latest confirmed layout. Positions can move while a save or a notice is in flight. */
function changeFor(step: Step, display: SurfaceHomeDisplay): Request | null {
  if (step.kind === "done") return null;
  if (step.kind !== "edit") return { change: step.kind };
  const current = display.layout?.layout ?? null;
  const blocks = homeBlocks(current, display.groups.flatMap(g => g.kind === "plugin" && g.owner_plugin_id ? [g.owner_plugin_id] : []));
  const edit = "index" in step.edit ? { ...step.edit, index: blocks.findIndex(block => blockKey(block) === step.block) } : step.edit;
  const layout = editLayout(blocks, edit, rowOverridesOf(current));
  return layout ? { change: "save", layout } : null;
}

export function bindHomeLayout(groups: HTMLElement, status: HTMLElement, host: EditorHost) {
  const queue: Step[] = [];
  const lifetime = new AbortController();
  // Both the layout and the notice above it can move a button between a field change and a click.
  const settled = afterPress(node => groups.contains(node) || status.contains(node), lifetime.signal);
  let notice: (() => void) | undefined;
  const displayNotice = () => { const show = notice; notice = undefined; show?.(); };
  const tell = (show: () => void) => { notice = show; settled(displayNotice); };
  let request: AbortController | undefined, retry: Request | undefined;
  let adjusting = false, redo = false, moved = false, deferred = false;
  const fieldFocused = () => {
    const field = groups.ownerDocument.activeElement;
    return adjusting && field && groups.contains(field) && field.matches("[data-home-layout-body],[data-home-layout-title],[data-home-layout-count]");
  };
  const cancel = () => {
    request?.abort();
    request = retry = notice = undefined;
    queue.length = 0;
    moved = adjusting = redo = deferred = false;
  };
  const saved = (change: "save" | "reset" | "undo", state: HomeLayoutState) => {
    const message = change === "save" ? "workbench.home.layout.saved" : change === "reset" ? "workbench.home.layout.reset-done"
      : redo ? "workbench.home.layout.undone" : "workbench.home.layout.redone";
    status.innerHTML = "<p>" + escapeHtml(layoutWord(message)) + "</p>"
      + (state.can_undo ? homeButton("layout:undo", layoutWord(redo ? "workbench.home.layout.redo" : "workbench.home.layout.undo")) : "");
  };
  const failed = () => {
    // A focusout between pointerdown and click must not replace the Retry button being pressed.
    if (status.querySelector('[data-home-control="layout:retry"]')) return;
    status.innerHTML = "<p>" + escapeHtml(layoutWord("workbench.home.layout.save-failed")) + "</p>"
      + homeButton("layout:retry", layoutWord("workbench.home.layout.retry"));
  };

  async function run(resubmitted?: Request) {
    const current = host.current();
    if (request || !current || retry || !host.visible() || host.reading()) return;
    const step = resubmitted ? undefined : queue.shift();
    if (step?.kind === "done") {
      adjusting = false;
      host.paint();
      groups.querySelector<HTMLElement>(".mw-first-page__section")?.focus({ preventScroll: true });
      return resume();
    }
    if (!step && !moved && !resubmitted) return;
    const change = resubmitted ?? (step ? changeFor(step, current) : { change: "read" as const });
    if (!change) { host.paint(); return resume(); }
    if (change.change === "read") moved = false;
    const active = groups.ownerDocument.activeElement;
    const control = active instanceof HTMLElement && groups.contains(active) && active.dataset.homeControl;
    const focus = step?.kind === "edit" && step.focus || (control ? '[data-home-control="' + CSS.escape(control) + '"]' : undefined);
    const pending = request = new AbortController();
    if (change.change !== "read") tell(() => { status.textContent = layoutWord("workbench.home.layout.saving"); });
    try {
      const state = await host.request(change, pending.signal);
      const latest = host.current();
      if (pending.signal.aborted || !latest) return;
      if (change.change === "read" && JSON.stringify(latest.layout) === JSON.stringify(state)) return;
      const changed = JSON.stringify(rowOverridesOf(latest.layout?.layout)) !== JSON.stringify(rowOverridesOf(state.layout));
      redo = change.change === "undo" && !redo;
      host.replace({ ...latest, layout: state });
      if (changed) await host.sync();
      if (pending.signal.aborted || !host.current()) return;
      host.paint();
      const verb = change.change;
      if (verb === "read") { tell(() => status.replaceChildren()); return; }
      if (!queue.some(item => item.kind !== "done")) tell(() => saved(verb, state));
      if (focus && !fieldFocused() && (active === groups.ownerDocument.activeElement || groups.ownerDocument.activeElement === groups.ownerDocument.body))
        groups.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
    } catch (error) {
      if (pending.signal.aborted) return;
      if (host.unsafeError(error)) { host.drop(); host.readFailed(error); }
      else if (change.change === "save") {
        // Retry the same snapshot, never replay a toggle or an undo on an uncertain result.
        retry = change;
        tell(failed);
      } else { queue.length = 0; host.readFailed(error); }
    } finally {
      if (request === pending) { request = undefined; resume(); }
    }
  }

  function resume(): void {
    if (retry) { tell(failed); return; }
    if (queue.length || moved) void run();
    else if (!request && deferred && !fieldFocused()) host.paint();
  }
  const enqueue = (step: Step) => {
    queue.push(step);
    resume();
  };
  const edit = (edit: LayoutEdit, focus?: string) => {
    const block = "index" in edit ? groups.querySelectorAll<HTMLElement>("[data-home-block]")[edit.index]?.dataset.homeBlock : undefined;
    enqueue({ kind: "edit", edit, block, focus });
  };
  const change = (event: Event) => handleHomeLayoutInputChange(event, adjusting, edit);
  const blur = () => { if (deferred && !retry) queueMicrotask(resume); };
  groups.addEventListener("change", change);
  groups.addEventListener("focusout", blur);
  return {
    get adjusting() { return adjusting; },
    get redo() { return redo; },
    holdPaint() {
      // Replacing a focused input before its change event drops the person's next field and interrupts composition.
      deferred = Boolean(retry || fieldFocused());
      return deferred;
    },
    act(key: string) {
      if (!host.current()) return;
      if (key === "adjust") {
        adjusting = true;
        host.paint();
        groups.querySelector<HTMLElement>("[data-home-adjust-bar] button")?.focus({ preventScroll: true });
      } else if (key === "layout:retry" && retry && !host.reading()) {
        const submitted = retry;
        retry = undefined;
        void run(submitted);
      } else if (key === "layout:done") enqueue({ kind: "done" });
      else handleLayoutActionKey(key, host, kind => enqueue({ kind }), edit);
    },
    changed() { moved = host.visible(); resume(); },
    resume, cancel, settled,
    dispose() {
      lifetime.abort();
      cancel();
      groups.removeEventListener("change", change);
      groups.removeEventListener("focusout", blur);
    },
  };
}
