import { escapeHtml as e, renderButton, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SurfaceHomeDisplay, SurfaceHomeRowDisplay } from "@molis-ai/molis-work-design-system";
import { homeButton, isPlacementControl, presentationWord, renderHomePeek, type HomeControl } from "./project-home-render.js";
import { unsettledSurfaceActions } from "./unsettled-surface-actions.js";
import type { PositionHost, ReadPosition } from "./project-position.js";

type Choice = { key: string; label: string; consequence: string[] };
type Prepared = { prepared: string; choices: Choice[] };
type Result = { kind: "peek"; row: SurfaceHomeRowDisplay; offers?: Prepared } | { kind: "placement"; title: string; description: string; offers?: Prepared };
type Selection = { key: string; original: HTMLElement; source: Record<string, unknown> };

/** Choice labels come from the Host already in the person's language. */
function choicesHtml(offers: Prepared | undefined, choice: Choice | undefined) {
  if (!offers) return "";
  if (choice) return '<div class="home-offers-controls"><strong>' + e(choice.label) + "</strong>"
    + choice.consequence.map(word => "<small>" + e(presentationWord(word)) + "</small>").join("")
    + renderButton({ label: uiText.text("common.control.cancel"), variant: "secondary", attrs: { "data-position-offer": "cancel" } })
    + renderButton({ label: uiText.text("workbench.position.confirm"), variant: "primary", attrs: { "data-position-offer": "confirm" } }) + "</div>";
  return '<div class="home-offers-controls">' + offers.choices.map(item => renderButton({ label: item.label, variant: "secondary",
    attrs: { "data-position-offer": item.key } }) + item.consequence.map(word => "<small>" + e(presentationWord(word)) + "</small>").join("")).join("") + "</div>";
}

/** An open peek is only the current position's selected row, read again after each list generation. */
export function createPositionPeek(root: HTMLElement, read: ReadPosition, host: PositionHost, ports: {
  source(): Record<string, unknown>; expanded(): boolean; visible(): boolean;
  displayed(): SurfaceHomeDisplay | undefined;
  lookup(key: string): HomeControl | undefined;
  navigate(click: HomeControl, trigger: HTMLElement): Promise<void>;
}) {
  const doc = root.ownerDocument;
  let dialog: HTMLDialogElement | undefined, content: HTMLElement | undefined, footer: HTMLElement | undefined;
  let selection: Selection | undefined, pending: AbortController | undefined, prepared: Prepared | undefined, confirming: Choice | undefined;
  const peekControls = new Map<string, HomeControl>(), unsettled = unsettledSurfaceActions(doc.location.pathname + doc.location.search);
  let refocusOpen = false, executing = false;
  const button = () => dialog?.querySelector<HTMLElement>('[data-home-control="close"]');
  const cancel = (source: Selection["source"], prepared: string) => {
    void read({ ...source, offer: { intent: "cancel", prepared } }, new AbortController().signal).catch(() => { /* Closing the source also releases its preparation. */ });
  };
  const release = () => {
    if (prepared && selection) cancel(selection.source, prepared.prepared);
    prepared = confirming = undefined;
  };
  const scrub = () => {
    if (dialog?.open) {
      refocusOpen ||= peekControls.has(doc.activeElement?.getAttribute("data-presentation-action") ?? "");
      button()?.focus({ preventScroll: true });
    }
    pending?.abort(); pending = undefined; executing = false;
    release(); peekControls.clear(); content?.replaceChildren(); footer?.replaceChildren();
  };
  function close(restore = true) {
    const before = selection, opened = dialog?.open;
    scrub(); selection = undefined; refocusOpen = false;
    if (!opened) return;
    dialog!.close();
    if (!restore) return;
    if (before?.original.isConnected && before.original.checkVisibility()) before.original.focus({ preventScroll: true });
    else if (root.isConnected && ports.visible()) [...root.querySelectorAll<HTMLElement>("button,summary,[tabindex='0']")]
      .find(control => control.checkVisibility() && !control.matches(":disabled"))?.focus({ preventScroll: true });
  }
  function setup() {
    if (dialog) return;
    dialog = doc.createElement("dialog");
    dialog.className = "mw-dialog home-peek";
    dialog.dataset.positionDialog = "";
    dialog.setAttribute("aria-label", presentationWord("peek"));
    dialog.innerHTML = '<div class="mw-dialog__shell">' + homeButton("close", uiText.text("common.control.close")) + '<div data-position-peek></div><div data-position-offers></div></div>';
    content = dialog.querySelector<HTMLElement>("[data-position-peek]")!;
    footer = dialog.querySelector<HTMLElement>("[data-position-offers]")!;
    // The notice popover owns this dialog too. Its outside-press handler must not dismiss the source on a dialog press.
    (root.parentElement ?? doc.body).append(dialog);
    dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
    dialog.addEventListener("close", () => { if (!dialog?.open) close(); });
    dialog.addEventListener("click", event => {
      const hit = (event.target as Element)?.closest<HTMLElement>("button");
      if (!hit || !event.isTrusted) return;
      if (hit.dataset.homeControl === "close") { close(); return; }
      if (hit.dataset.positionRetry !== undefined) {
        if (!pending) void refresh(true);
        return;
      }
      const target = peekControls.get(hit.dataset.presentationAction ?? "");
      if (target) { void ports.navigate(target, hit); return; }
      const id = hit.dataset.positionOffer;
      if (!id || pending || !prepared || !selection) return;
      if (id === "confirm" && confirming) { void execute(selection, prepared, confirming); return; }
      if (id === "cancel") { release(); drawChoices(); button()?.focus(); void refresh(); return; }
      confirming = prepared.choices.find(choice => choice.key === id);
      drawChoices(); footer?.querySelector<HTMLElement>('[data-position-offer="cancel"]')?.focus();
    });
  }
  function drawChoices() {
    if (!footer) return;
    footer.innerHTML = executing || selection && unsettled.has(selection.key) ? '<p role="status">' + e(uiText.text(executing ? "workbench.position.running" : "workbench.position.unknown")) + "</p>"
      : choicesHtml(prepared, confirming);
  }
  async function execute(open: Selection, offer: Prepared, choice: Choice) {
    const task = pending = new AbortController();
    executing = true;
    unsettled.keep(open.key, offer.prepared);
    drawChoices();
    button()?.focus();
    try {
      const result = await read<{ title: string }>({ ...open.source, offer: { intent: "confirm", prepared: offer.prepared, choice: choice.key } }, task.signal);
      if (pending !== task || task.signal.aborted) return;
      unsettled.clear(open.key); prepared = confirming = undefined;
      close();
      const control = ports.lookup(open.key);
      host.receipt(control && isPlacementControl(control.target.kind) ? result.title : uiText.text("common.presentation.done") + " · " + result.title);
      host.changed();
    } catch (error) {
      if (pending !== task || task.signal.aborted) return;
      executing = false;
      prepared = confirming = undefined;
      const code = (error as { code?: string } | null)?.code;
      if (code && code !== "actions.outcome_unknown" && code !== "actions.cancelled") {
        unsettled.clear(open.key);
        host.receipt(uiText.text("workbench.position.changed"));
        host.changed();
      }
      drawChoices();
    } finally { if (pending === task) pending = undefined; }
  }
  async function refresh(retry = false) {
    if (!selection) return;
    const open = selection, click = ports.lookup(open.key), data = ports.displayed();
    if (!click || !data || !ports.visible()) { close(); return; }
    if (isPlacementControl(click.target.kind) && dialog?.open && !retry) { close(); return; }
    const task = pending = new AbortController();
    try {
      const result = await read<Result>({ ...open.source, click, ...(ports.expanded() ? { expanded: true } : {}) }, task.signal);
      if (pending !== task || task.signal.aborted || !ports.visible()) {
        if (result.offers) cancel(open.source, result.offers.prepared);
        return;
      }
      setup();
      if (unsettled.has(open.key) && result.offers) cancel(open.source, result.offers.prepared);
      else prepared = result.offers;
      dialog!.setAttribute("aria-label", result.kind === "placement" ? result.title : presentationWord("peek"));
      content!.innerHTML = result.kind === "peek" ? renderHomePeek(data, result.row, peekControls)
        : '<h2>' + e(result.title) + '</h2><p>' + e(result.description) + '</p>'
          + (!result.offers ? '<p role="status">' + e(uiText.text("workbench.position.no-actions")) + '</p>' : '');
      drawChoices();
      if (!dialog!.open) dialog!.showModal();
      (refocusOpen ? content!.querySelector<HTMLElement>("[data-presentation-action]") : button())?.focus({ preventScroll: true });
      refocusOpen = false;
    } catch (error) {
      if (pending !== task || task.signal.aborted || !ports.visible()) return;
      setup();
      dialog!.setAttribute("aria-label", presentationWord("peek"));
      content!.innerHTML = '<p role="alert" data-position-error></p>'
        + renderButton({ label: uiText.text("common.control.retry"), variant: "secondary", attrs: { "data-position-retry": "" } });
      molisWorkRequest.show(content!.querySelector<HTMLElement>("[data-position-error]")!, error, uiText.text("workbench.position.could-not-read"));
      drawChoices();
      if (!dialog!.open) dialog!.showModal();
      content!.querySelector<HTMLElement>("[data-position-retry]")?.focus();
    }
    finally { if (pending === task) pending = undefined; }
  }
  return { scrub, refresh, close,
    open(key: string, original: HTMLElement) { close(); selection = { key, original, source: ports.source() }; void refresh(); },
    destroy() { close(); dialog?.remove(); },
  };
}
