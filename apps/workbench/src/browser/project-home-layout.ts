import type { FormKind } from "@molis-ai/molis-work-contracts/platform/presentation";
import type { HomeLayout, HomeLayoutState } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { afterPress } from "@molis-ai/molis-work-plugin-sdk/browser";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";
import { blockKey, editLayout, homeBlocks, homeButton, layoutWord, rowOverridesOf, type LayoutEdit } from "./project-home-render.js";

type Request = { change: "save"; layout: HomeLayout } | { change: "read" | "undo" | "reset" };
type EditStep = {
  kind: "edit"; edit: LayoutEdit; block?: string; focus?: string; shown?: string;
  sizeError?: string;
  uncertain?: { before: HomeLayout | null; sent: HomeLayout };
};
type Step = EditStep | { kind: "reset" | "undo" | "done" };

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

/** The host refused this write before dispatch. Retry with the corrected field, never its oversized predecessor. */
function takeCorrections(step: EditStep, queue: Step[]) {
  const edit = step.edit;
  const block = edit.kind === "add-text" ? "text:" + edit.block_id : step.block;
  for (let i = 0; i < queue.length;) {
    const next = queue[i];
    if (next?.kind !== "edit" || next.edit.kind !== "text") break;
    if (next.block !== block) { i++; continue; }
    if (edit.kind === "text" && edit.field === next.edit.field) edit.value = next.edit.value;
    else if (edit.kind === "add-text" && edit.draft) edit.draft[next.edit.field] = next.edit.value;
    else { i++; continue; }
    queue.splice(i, 1);
  }
}

/** Reconcile the field the person saw with the latest read, including a lost save receipt. */
function resolveEdit(step: EditStep, current: HomeLayout | null): "apply" | "present" | "conflict" | "check" {
  const { uncertain, edit } = step;
  if (edit.kind === "text") {
    const block = current?.blocks.find(item => blockKey(item) === step.block);
    if (block?.kind !== "text") return "apply"; // changeFor signals that the block is missing.
    // A textarea presents CRLF as LF. Compare what was shown without rewriting the saved text.
    const found = block[edit.field].replace(/\r\n?/gu, "\n");
    if (found === edit.value) return "present";
    return found === step.shown ? "apply" : "conflict";
  }
  if (!uncertain) return "apply";
  const actual = JSON.stringify(current);
  if (actual === JSON.stringify(uncertain.sent)) return "present";
  if (actual === JSON.stringify(uncertain.before)) return "apply";
  if (edit.kind === "add-text") {
    const block = current?.blocks.find(item => item.kind === "text" && item.block_id === edit.block_id);
    if (!block) return "apply";
    return "present";
  }
  // A move, toggle or deletion cannot be safely repeated on a different layout.
  return "check";
}

export function bindHomeLayout(groups: HTMLElement, status: HTMLElement, host: EditorHost) {
  const queue: Step[] = [];
  const lifetime = new AbortController();
  // Both the layout and the notice above it can move a button between a field change and a click.
  const settled = afterPress(node => groups.contains(node) || status.contains(node), lifetime.signal);
  let notice: (() => void) | undefined;
  const displayNotice = () => { const show = notice; notice = undefined; show?.(); };
  const tell = (show: () => void) => { notice = show; settled(displayNotice); };
  let request: AbortController | undefined, retry: "save" | "read" | undefined;
  let separate: { block: HTMLElement; conflict: boolean } | undefined;
  let adjusting = false, redo = false, moved = false, deferred = false;
  const fieldFocused = () => {
    const field = groups.ownerDocument.activeElement;
    return adjusting && field && groups.contains(field) && field.matches("[data-home-layout-body],[data-home-layout-title],[data-home-layout-count]");
  };
  const cancel = () => {
    request?.abort();
    request = retry = notice = separate = undefined;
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
    if (!retry || status.querySelector('[data-home-control="layout:retry"]')) return;
    const reread = retry === "read";
    const message = reread ? "workbench.home.layout.read-failed" : "workbench.home.layout.save-failed";
    const button = reread ? "workbench.home.layout.reload" : "workbench.home.layout.retry";
    const sizeError = !reread && queue[0]?.kind === "edit" && queue[0].sizeError;
    status.innerHTML = "<p>" + escapeHtml(sizeError || layoutWord(message)) + "</p>" + homeButton("layout:retry", layoutWord(button));
  };

  // A concurrent edit or reset may have replaced this text. Keep its fields
  // on screen until the person chooses whether to save both together under a fresh identity.
  const offerCopy = () => {
    if (!separate || status.querySelector('[data-home-control="layout:save-new"]')) return;
    const position = [...groups.querySelectorAll("[data-home-block]")].indexOf(separate.block) + 1;
    status.innerHTML = "<p>" + escapeHtml(layoutWord(separate.conflict ? "workbench.home.layout.text-changed" : "workbench.home.layout.text-removed", { position })) + "</p>"
      + homeButton("layout:save-new", layoutWord("workbench.home.layout.save-new"), true)
      + homeButton("layout:discard", layoutWord("workbench.home.layout.discard"));
  };
  const resolveCopy = (save: boolean) => {
    if (!separate) return;
    const { block } = separate;
    const title = block.querySelector<HTMLTextAreaElement>("[data-home-layout-title]")!;
    const body = block.querySelector<HTMLTextAreaElement>("[data-home-layout-body]")!;
    // These fields contain the latest edits, including the change from pressing this button.
    for (let i = queue.length - 1; i >= 0; i--) {
      const item = queue[i];
      if (item?.kind === "edit" && item.block === block.dataset.homeBlock) queue.splice(i, 1);
    }
    if (save) {
      const block_id = crypto.randomUUID();
      block.dataset.homeBlock = "text:" + block_id;
      queue.unshift({ kind: "edit", edit: { kind: "add-text", block_id, draft: { title: title.value, body: body.value } } });
    }
    separate = undefined;
    deferred = true;
    tell(() => status.replaceChildren());
    resume();
  };

  async function run(reread = false) {
    const current = host.current();
    if (request || !current || retry || !host.visible() || host.reading()) return;
    const step = reread || (moved && queue[0]?.kind === "edit") ? undefined : queue.shift();
    if (step?.kind === "done") {
      adjusting = false;
      host.paint();
      groups.querySelector<HTMLElement>(".mw-first-page__section")?.focus({ preventScroll: true });
      return resume();
    }
    if (!step && !moved && !reread) return;
    if (step?.kind === "edit" && step.sizeError) takeCorrections(step, queue);
    const resolution = step?.kind === "edit" ? resolveEdit(step, current.layout?.layout ?? null) : "apply";
    const change = resolution !== "apply" ? null : step ? changeFor(step, current) : { change: "read" as const };
    if (!change) {
      if (resolution === "check") tell(() => { status.textContent = layoutWord("workbench.home.layout.check-change"); });
      if (resolution === "present") tell(() => { status.textContent = layoutWord("workbench.home.layout.saved"); });
      if (resolution !== "present" && step?.kind === "edit" && step.edit.kind === "text" && step.block) {
        const block = [...groups.querySelectorAll<HTMLElement>("[data-home-block]")].find(item => item.dataset.homeBlock === step.block);
        if (block) { queue.unshift(step); separate = { block, conflict: resolution === "conflict" }; tell(offerCopy); return; }
      }
      host.paint();
      return resume();
    }
    if (change.change === "read") moved = false;
    const active = groups.ownerDocument.activeElement;
    const control = active instanceof HTMLElement && groups.contains(active) && active.dataset.homeControl;
    const focus = step?.kind === "edit" && step.focus || (control ? '[data-home-control="' + CSS.escape(control) + '"]' : undefined);
    const pending = request = new AbortController();
    if (change.change !== "read") tell(() => { status.textContent = layoutWord("workbench.home.layout.saving"); });
    else if (reread) tell(() => { status.textContent = layoutWord("workbench.home.layout.reading"); });
    let confirmed = false;
    try {
      const state = await host.request(change, pending.signal);
      confirmed = true;
      const latest = host.current();
      if (pending.signal.aborted || !latest) return;
      if (change.change === "read" && JSON.stringify(latest.layout) === JSON.stringify(state)) {
        if (reread) tell(() => status.replaceChildren());
        return;
      }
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
      else if (!confirmed && change.change === "save" && step?.kind === "edit") {
        const sizeError = (error as { code?: unknown } | null)?.code === "actions.input_too_large" ? molisWorkRequest.text(error) : undefined;
        queue.unshift({ ...step, sizeError, uncertain: sizeError ? undefined : { before: current.layout?.layout ?? null, sent: change.layout } });
        retry = "save";
        tell(failed);
      } else if (adjusting || queue.length) {
        // An undo or reset may already have applied. Read its outcome before saving the later fields.
        retry = "read";
        tell(failed);
      } else host.readFailed(error);
    } finally {
      if (request === pending) { request = undefined; resume(); }
    }
  }

  function resume(): void {
    if (separate) { tell(offerCopy); return; }
    if (retry) { tell(failed); return; }
    if (queue.length || moved) void run();
    else if (!request && deferred && !fieldFocused()) host.paint();
  }
  const enqueue = (step: Step) => {
    // Done belongs after any edits made while waiting to retry. There can only be one exit.
    if (queue.at(-1)?.kind === "done") {
      if (step.kind !== "done") queue.splice(queue.length - 1, 0, step);
    } else queue.push(step);
    resume();
  };
  const edit = (edit: LayoutEdit, focus?: string) => {
    const block = "index" in edit ? groups.querySelectorAll<HTMLElement>("[data-home-block]")[edit.index]?.dataset.homeBlock : undefined;
    enqueue({ kind: "edit", edit, block, focus });
  };
  // Repainting waits for the active field. If it changes twice, the second edit starts from the first one.
  const written = new WeakMap<HTMLTextAreaElement, string>();
  const change = (event: Event) => handleHomeLayoutInputChange(event, adjusting, change => {
    const field = event.target;
    if (change.kind !== "text" || !(field instanceof HTMLTextAreaElement)) return edit(change);
    const block = field.closest<HTMLElement>("[data-home-block]")?.dataset.homeBlock;
    const shown = written.get(field) ?? field.defaultValue;
    written.set(field, change.value);
    enqueue({ kind: "edit", edit: change, block, shown });
  });
  const blur = () => { if (deferred && !retry) queueMicrotask(resume); };
  groups.addEventListener("change", change);
  groups.addEventListener("focusout", blur);
  return {
    get adjusting() { return adjusting; },
    get redo() { return redo; },
    holdPaint() {
      // Replacing a focused input before its change event drops the person's next field and interrupts composition.
      deferred = Boolean(retry || fieldFocused() || queue.some(item => item.kind === "edit" && item.edit.kind === "text"));
      return deferred;
    },
    act(key: string) {
      if (!host.current()) return;
      if (key === "adjust") {
        adjusting = true;
        host.paint();
        groups.querySelector<HTMLElement>("[data-home-adjust-bar] button")?.focus({ preventScroll: true });
      } else if (key === "layout:retry" && retry && !host.reading()) {
        retry = undefined;
        void run(true);
      } else if (key === "layout:save-new" || key === "layout:discard") resolveCopy(key === "layout:save-new");
      else if (key === "layout:done") enqueue({ kind: "done" });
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
