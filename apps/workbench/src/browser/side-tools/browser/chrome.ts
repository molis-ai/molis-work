import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {
  BrowserControlMode,
  BrowserPageProblem,
  BrowserPageState,
} from "@molis-ai/molis-work-contracts/services/browser";
import { attentionStore } from "../../attention-store.js";
import { aiName, reviewFieldText, reviewWordsText, surfaceReviews, type SurfaceReview } from "../reviews.js";

export const browserButton = (action: string, label: string, kind = "secondary", scope?: string) =>
  '<button class="mw-btn mw-btn--' +
  kind +
  ' mw-btn--sm" type="button" data-browser-action="' +
  action +
  '"' +
  (scope === undefined ? "" : ' data-scope="' + esc(scope) + '"') +
  ">" +
  esc(label) +
  "</button>";

function problemText(fault: BrowserPageProblem | null): string {
  if (!fault) return "";
  switch (fault.code) {
    case "browser.not_found":
      return globalThis.t.text("workbench.side-panel-browser.problem-not-found");
    case "browser.profile_in_use":
      return globalThis.t.text("workbench.side-panel-browser.problem-profile-in-use");
    case "browser.crashed":
      return globalThis.t.text("workbench.side-panel-browser.problem-crashed");
    case "browser.page_crashed":
      return globalThis.t.text("workbench.side-panel-browser.problem-page-crashed");
    case "browser.blocked_scheme":
      return globalThis.t.text("workbench.side-panel-browser.problem-blocked-scheme", { scheme: fault.scheme || "" });
    case "browser.start_failed":
      if (fault.detail === "closed") return globalThis.t.text("workbench.side-panel-browser.problem-start-closed");
      if (fault.detail === "timeout") return globalThis.t.text("workbench.side-panel-browser.problem-start-timeout");
      if (fault.detail === "launch_error" && fault.engine)
        return globalThis.t.text("workbench.side-panel-browser.problem-start-engine-failed", { engine: fault.engine });
      if (fault.detail === "exited" && fault.engine)
        return globalThis.t.text("workbench.side-panel-browser.problem-start-engine-exited", { engine: fault.engine });
      return globalThis.t.text("workbench.side-panel-browser.problem-start-failed");
    case "browser.load_failed":
      switch (fault.detail) {
        case "forbidden_origin":
          return globalThis.t.text("workbench.side-panel-browser.problem-load-forbidden-origin");
        case "name_not_resolved":
          return globalThis.t.text("workbench.side-panel-browser.problem-load-name-not-resolved");
        case "network_disconnected":
          return globalThis.t.text("workbench.side-panel-browser.problem-load-network-disconnected");
        case "connection_refused":
          return globalThis.t.text("workbench.side-panel-browser.problem-load-connection-refused");
        case "timed_out":
          return globalThis.t.text("workbench.side-panel-browser.problem-load-timed-out");
        case "cert_error":
          return globalThis.t.text("workbench.side-panel-browser.problem-load-cert-error");
        case "blocked_by_client":
          return globalThis.t.text("workbench.side-panel-browser.problem-load-blocked-by-client");
        case "aborted":
          return globalThis.t.text("workbench.side-panel-browser.problem-load-aborted");
        case "other":
          if (fault.error_text)
            return globalThis.t.text("workbench.side-panel-browser.problem-load-other", { detail: fault.error_text });
        default:
          return globalThis.t.text("workbench.side-panel-browser.problem-load-unreachable");
      }
    default:
      return globalThis.t.text("workbench.side-panel-browser.problem-load-unreachable");
  }
}

interface ChromeElements {
  view: HTMLElement;
  address: HTMLInputElement;
  cover: HTMLElement;
  coverCopy: HTMLElement;
  strip: HTMLElement;
  sheet: HTMLElement;
  control: HTMLElement;
  marker: HTMLElement;
  fileInput: HTMLInputElement;
  picker: HTMLElement;
  lock: HTMLElement;
  identity: HTMLElement;
  addressField: HTMLElement;
  tool(name: string): HTMLButtonElement;
}

function paintBrowserCover(
  els: ChromeElements,
  state: BrowserPageState,
  say: (text: string, urgent?: boolean) => void,
): void {
  const fault = state.problem;
  const faultText = problemText(fault);
  const blank = !state.url && !state.loading;
  if (fault && (state.status === "unavailable" || state.status === "stopped" || state.status === "crashed")) {
    els.cover.hidden = false;
    const action =
      fault.code === "browser.not_found"
        ? browserButton("retry", globalThis.t.text("common.control.retry"))
        : fault.code === "browser.page_crashed"
          ? browserButton("reload", globalThis.t.text("workbench.side-panel-browser.reload"))
          : browserButton("restart", globalThis.t.text("workbench.side-panel-browser.restart-browser"));
    const title =
      fault.code === "browser.not_found"
        ? globalThis.t.text("workbench.side-panel-browser.no-browser-available")
        : fault.code === "browser.page_crashed"
          ? globalThis.t.text("workbench.side-panel-browser.page-crashed")
          : globalThis.t.text("workbench.side-panel-browser.browser-not-running");
    els.coverCopy.innerHTML =
      '<p class="side-browser-cover-title">' + esc(title) + "</p><p>" + esc(faultText) + "</p>" + action;
    say(faultText, true);
  } else if (state.status === "starting") {
    els.cover.hidden = false;
    els.coverCopy.innerHTML =
      '<p class="side-browser-cover-title">' +
      esc(globalThis.t.text("workbench.side-panel-browser.starting-browser")) +
      "</p>";
  } else if (blank) {
    els.cover.hidden = false;
    els.coverCopy.innerHTML =
      '<p class="side-browser-cover-title">' +
      esc(globalThis.t.text("workbench.side-panel-browser.enter-address-above-start-browsing")) +
      "</p><p>" +
      esc(globalThis.t.text("workbench.side-panel-browser.sign-ins-here-separate-own-browser-site-sign")) +
      (state.engine
        ? "</p><p>" + esc(globalThis.t.text("workbench.side-panel-browser.using-name-computer", { name: state.engine }))
        : "") +
      "</p>";
  } else els.cover.hidden = true;

  if (fault && els.cover.hidden) {
    els.strip.hidden = false;
    els.strip.dataset.tone = "problem";
    els.strip.innerHTML =
      "<p>" +
      esc(faultText) +
      "</p>" +
      (fault.code === "browser.load_failed"
        ? browserButton("reload", globalThis.t.text("workbench.side-panel-browser.refresh"))
        : "");
    say(faultText, true);
  } else if (state.popup_depth > 0) {
    els.strip.hidden = false;
    els.strip.dataset.tone = "popup";
    els.strip.innerHTML =
      "<p>" +
      esc(globalThis.t.text("workbench.side-panel-browser.window-page-opened-example-sign-closing-returns-original")) +
      "</p>" +
      browserButton("popup-close", globalThis.t.text("workbench.side-panel-browser.close-return"));
  } else {
    els.strip.hidden = true;
    els.strip.innerHTML = "";
  }
}

function paintBrowserSheet(
  els: ChromeElements,
  projectId: string,
  seenDownloads: ReadonlySet<string>,
  state: BrowserPageState,
): void {
  const dialog = state.dialog,
    chooser = state.file_chooser;
  const download = [...state.downloads]
    .reverse()
    .find((item) => item.state === "completed" && !seenDownloads.has(item.id));
  if (dialog) {
    const title =
      {
        alert: globalThis.t.text("workbench.side-panel-browser.message-page"),
        confirm: globalThis.t.text("workbench.side-panel-browser.page-asks-confirm"),
        prompt: globalThis.t.text("workbench.side-panel-browser.page-asks-input"),
        beforeunload: globalThis.t.text("workbench.side-panel-browser.leave-page"),
      }[dialog.type] || globalThis.t.text("workbench.side-panel-browser.message-page");
    els.sheet.innerHTML =
      '<h2 id="side-browser-sheet-title">' +
      esc(title) +
      " · " +
      esc(state.origin) +
      "</h2><p>" +
      esc(dialog.message) +
      "</p>" +
      (dialog.type === "prompt"
        ? '<input type="text" data-browser-prompt value="' +
          esc(dialog.default_prompt) +
          '" aria-label="' +
          esc(globalThis.t.text("workbench.side-panel-browser.input")) +
          '">'
        : "") +
      '<div class="side-browser-actions">' +
      (dialog.type === "alert" ? "" : browserButton("dialog-cancel", globalThis.t.text("common.control.cancel"))) +
      browserButton(
        "dialog-accept",
        dialog.type === "beforeunload"
          ? globalThis.t.text("workbench.side-panel-browser.leave")
          : globalThis.t.text("common.control.confirm"),
        "primary",
      ) +
      "</div>";
    els.sheet.dataset.kind = "dialog";
    els.sheet.dataset.id = dialog.id;
    els.sheet.hidden = false;
  } else if (chooser) {
    els.sheet.innerHTML =
      '<h2 id="side-browser-sheet-title">' +
      esc(globalThis.t.text("workbench.side-panel-browser.page-asks-file")) +
      "</h2><p>" +
      esc(
        globalThis.t.text("workbench.side-panel-browser.files-choose-will-be-sent-origin", {
          origin: state.origin || globalThis.t.text("workbench.side-panel-browser.page"),
        }),
      ) +
      '</p><div class="side-browser-actions">' +
      browserButton("file-cancel", globalThis.t.text("common.control.cancel")) +
      browserButton(
        "file-pick",
        chooser.multiple
          ? globalThis.t.text("workbench.side-panel-browser.choose-files")
          : globalThis.t.text("workbench.side-panel-browser.choose-file"),
        "primary",
      ) +
      "</div>";
    els.sheet.dataset.kind = "file";
    els.sheet.dataset.id = chooser.id;
    els.sheet.hidden = false;
    els.fileInput.multiple = !!chooser.multiple;
  } else if (download) {
    els.sheet.innerHTML =
      '<h2 id="side-browser-sheet-title">' +
      esc(globalThis.t.text("workbench.side-panel-browser.download-finished")) +
      "</h2><p>" +
      esc(download.filename) +
      '</p><div class="side-browser-actions">' +
      browserButton("download-dismiss", globalThis.t.text("common.control.close")) +
      '<a class="mw-btn mw-btn--primary mw-btn--sm" data-browser-download="' +
      esc(download.id) +
      '" href="/projects/' +
      encodeURIComponent(projectId) +
      "/api/browser/downloads/" +
      encodeURIComponent(download.id) +
      '" download="' +
      esc(download.filename) +
      '">' +
      esc(globalThis.t.text("workbench.side-panel-browser.save-computer")) +
      "</a></div>";
    els.sheet.dataset.kind = "download";
    els.sheet.dataset.id = download.id;
    els.sheet.hidden = false;
  } else {
    els.sheet.hidden = true;
    els.sheet.innerHTML = "";
    delete els.sheet.dataset.kind;
  }
}

function paintBrowserControl(
  els: ChromeElements,
  state: BrowserPageState,
  say: (text: string, urgent?: boolean) => void,
): void {
  const mode = state.control?.mode || "person",
    activity = state.control?.activity;
  if (mode === "assistant") {
    const working = globalThis.t.text("workbench.side-panel-browser.assistant-working-here", { who: aiName(state.control.plugin_id) });
    els.control.hidden = false;
    els.control.dataset.mode = mode;
    els.control.innerHTML =
      "<p><strong>" +
      esc(working) +
      "</strong> · " +
      esc(activity?.summary || state.origin) +
      "</p>" +
      browserButton("takeover", globalThis.t.text("workbench.side-panel-browser.take-over"));
    if (activity?.point) {
      const scaleX = els.view.clientWidth / (state.viewport.width || 1),
        scaleY = els.view.clientHeight / (state.viewport.height || 1);
      els.marker.style.left = activity.point.x * scaleX + "px";
      els.marker.style.top = activity.point.y * scaleY + "px";
      els.marker.hidden = false;
    } else els.marker.hidden = true;
    say(activity?.summary || working);
  } else if (mode === "taken-over") {
    els.control.hidden = false;
    els.control.dataset.mode = mode;
    els.marker.hidden = true;
    els.control.innerHTML =
      "<p>" +
      esc(globalThis.t.text("workbench.side-panel-browser.have-taken-over-assistant-paused")) +
      "</p>" +
      browserButton("handback", globalThis.t.text("workbench.side-panel-browser.hand-back-assistant"), "primary");
  } else {
    els.control.hidden = true;
    els.control.innerHTML = "";
    els.marker.hidden = true;
  }
}

/** Address bar, status announcements and controls rendered from the page's current state. */
export function createBrowserView(root: HTMLElement, projectId: string) {
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const tool = (name: string) => $<HTMLButtonElement>('[data-browser-action="' + name + '"]');
  const els: ChromeElements = {
    view: $("[data-browser-view]"),
    address: $<HTMLInputElement>("[data-browser-address]"),
    cover: $("[data-browser-cover]"),
    coverCopy: $("[data-browser-cover-copy]"),
    strip: $("[data-browser-strip]"),
    sheet: $("[data-browser-sheet]"),
    control: $("[data-browser-control]"),
    marker: $("[data-browser-marker]"),
    fileInput: $<HTMLInputElement>("[data-browser-file]"),
    picker: $("[data-search-picker]"),
    lock: $("[data-browser-lock]"),
    identity: $("[data-browser-identity]"),
    addressField: $("[data-browser-address-field]"),
    tool,
  };
  const live = root.querySelector<HTMLElement>("[data-browser-live]");
  const seenDownloads = new Set<string>();
  let announced = "",
    announcedUrgent = false,
    alertHeld = false;

  const say = (text: string, urgent = false) => {
    urgent = !!urgent;
    if (!text || (alertHeld && !urgent) || (text === announced && urgent === announcedUrgent)) return;
    announced = text;
    announcedUrgent = urgent;
    alertHeld = urgent;
    window.molisAnnounce?.(text, { urgent });
  };
  const clearError = () => {
    if (!live) return;
    live.innerHTML = "";
    live.hidden = true;
  };
  const showError = (error: unknown, fallback?: string) => {
    const fallbackText = fallback ?? globalThis.t.text("workbench.side-panel-browser.that-did-not-finish");
    const text = molisWorkRequest.text(error, fallbackText);
    if (live) {
      live.hidden = !text;
      if (text) molisWorkRequest.show(live, error, fallbackText);
      else live.innerHTML = "";
    }
    say(text, true);
  };
  const inLive = (target: EventTarget | null) =>
    Boolean(
      target && typeof (target as Element).closest === "function" && (target as Element).closest("[data-browser-live]"),
    );
  root.addEventListener(
    "pointerdown",
    (event) => {
      if (inLive(event.target)) return;
      alertHeld = false;
      clearError();
    },
    true,
  );
  root.addEventListener(
    "keydown",
    (event) => {
      if (["Shift", "Control", "Alt", "Meta"].includes(event.key) || inLive(event.target)) return;
      alertHeld = false;
      clearError();
    },
    true,
  );

  const renderSheet = (state: BrowserPageState) => paintBrowserSheet(els, projectId, seenDownloads, state);
  const renderControl = (state: BrowserPageState) => paintBrowserControl(els, state, say);
  const render = (state: BrowserPageState) => {
    tool("back").disabled = !state.can_go_back;
    tool("forward").disabled = !state.can_go_forward;
    tool("reload").hidden = state.loading;
    tool("stop").hidden = !state.loading;
    tool("give").disabled = !state.url;
    if (document.activeElement !== els.address && els.picker.hidden) els.address.value = state.url || "";
    els.lock.hidden = !state.secure;
    els.identity.hidden = state.secure;
    els.addressField.title = state.origin
      ? (state.secure
          ? globalThis.t.text("workbench.side-panel-browser.secure-connection") + " · "
          : globalThis.t.text("workbench.side-panel-browser.connection-not-encrypted") + " · ") + state.origin
      : "";
    els.view.setAttribute(
      "aria-label",
      state.title || state.origin
        ? globalThis.t.text("workbench.side-panel-browser.named-page", { title: state.title || state.origin })
        : globalThis.t.text("workbench.side-panel-browser.web-page"),
    );
    paintBrowserCover(els, state, say);
    renderSheet(state);
    renderControl(state);
    if (state.status === "ready" && !state.loading && state.title && !state.problem)
      say(globalThis.t.text("workbench.side-panel-browser.opened-title", { title: state.title }));
  };

  return {
    view: els.view,
    address: els.address,
    picker: els.picker,
    cover: els.cover,
    sheet: els.sheet,
    fileInput: els.fileInput,
    tool,
    say,
    showError,
    render,
    renderSheet,
    renderControl,
    markDownloadSeen(id: string) {
      seenDownloads.add(id);
    },
  };
}

interface Site {
  scope: string;
  decision: "allow" | "block";
}
const sitesUrl = "/api/browser/sites";
export const setSite = (scope: string, decision: Site["decision"] | "forget") =>
  molisWorkRequest(sitesUrl, {
    body: { scope, decision },
    fallback: globalThis.t.text("workbench.side-panel-browser.not-saved"),
  });

function sitesMarkup(here: string, rows: Site[], enabled: boolean): string {
  const mine = rows.find((row) => row.scope === here);
  const label = (row: Site) =>
    row.decision === "allow"
      ? globalThis.t.text("workbench.side-panel-browser.may-act-without-asking")
      : globalThis.t.text("workbench.side-panel-browser.blocked-looking-acting");
  const others = rows.filter((row) => row.scope !== here);
  return (
    "<h2>" +
    esc(globalThis.t.text("workbench.side-panel-browser.what-assistant-may-do-sites")) +
    "</h2>" +
    (here
      ? "<p>" +
        esc(here) +
        " · " +
        esc(mine ? label(mine) : globalThis.t.text("workbench.side-panel-browser.asks-before-every-action")) +
        '</p><div class="side-browser-actions-row">' +
        (mine?.decision !== "allow"
          ? browserButton(
              "site-allow",
              globalThis.t.text("workbench.side-panel-browser.may-act-without-asking"),
              "secondary",
              here,
            )
          : "") +
        (mine?.decision !== "block"
          ? browserButton(
              "site-block",
              globalThis.t.text("workbench.side-panel-browser.block-assistant-site"),
              "secondary",
              here,
            )
          : "") +
        (mine
          ? browserButton(
              "site-forget",
              globalThis.t.text("workbench.side-panel-browser.ask-every-time-again"),
              "ghost",
              here,
            )
          : "") +
        "</div>"
      : "<p>" + esc(globalThis.t.text("workbench.side-panel-browser.open-site-set-here")) + "</p>") +
    (others.length
      ? "<ul>" +
        others
          .map(
            (row) =>
              "<li><span>" +
              esc(row.scope) +
              " · " +
              esc(label(row)) +
              '</span><button class="mw-btn mw-btn--ghost mw-btn--sm" type="button" data-browser-action="site-forget" data-scope="' +
              esc(row.scope) +
              '">' +
              esc(globalThis.t.text("workbench.side-panel-browser.undo")) +
              "</button></li>",
          )
          .join("") +
        "</ul>"
      : "") +
    '<p class="side-browser-cover-copy">' +
    esc(globalThis.t.text("workbench.side-panel-browser.uploading-file-always-asks-first")) +
    "</p>" +
    '<label class="side-browser-toggle"><input type="checkbox" data-browser-ai' +
    (enabled ? " checked" : "") +
    "> " +
    esc(globalThis.t.text("workbench.side-panel-browser.let-assistant-use-side-panel-browser")) +
    "</label>"
  );
}

export function bindSites(
  sitesBox: HTMLElement,
  current: () => BrowserPageState | null,
  say: (text: string, urgent?: boolean) => void,
  fail: (error: unknown, fallback?: string) => void,
) {
  let sitesRender = 0;
  const renderSites = async () => {
    const here = current()?.origin || "",
      request = ++sitesRender;
    let rows: Site[], enabled: boolean;
    try {
      rows = (await molisWorkRequest<{ sites: Site[] }>(sitesUrl)).sites || [];
      enabled = (await molisWorkRequest<{ enabled: boolean }>("/api/browser/ai")).enabled !== false;
    } catch (error) {
      if (request !== sitesRender || sitesBox.hidden) return;
      sitesBox.innerHTML =
        "<h2>" +
        esc(globalThis.t.text("workbench.side-panel-browser.what-assistant-may-do-sites")) +
        '</h2><p class="side-browser-sites-error" role="alert"></p><div class="side-browser-actions-row">' +
        browserButton("sites-retry", globalThis.t.text("common.control.retry")) +
        "</div>";
      molisWorkRequest.show(sitesBox.querySelector<HTMLElement>(".side-browser-sites-error")!, error);
      return;
    }
    if (request !== sitesRender || sitesBox.hidden) return;
    sitesBox.innerHTML = sitesMarkup(here, rows, enabled);
  };
  sitesBox.addEventListener("change", async (event) => {
    const target = event.target as HTMLInputElement | null;
    if (target?.nodeType !== 1 || !target.matches("input[data-browser-ai]")) return;
    const enabled = target.checked;
    try {
      await molisWorkRequest("/api/browser/ai", { body: { enabled } });
    } catch (error) {
      target.checked = !enabled;
      fail(error, globalThis.t.text("workbench.side-panel-browser.not-saved"));
      return;
    }
    say(
      enabled
        ? globalThis.t.text("workbench.side-panel-browser.assistant-may-use-side-panel-browser-still-asks")
        : globalThis.t.text("workbench.side-panel-browser.assistant-no-longer-uses-side-panel-browser"),
    );
  });
  return {
    renderSites,
    async toggle(button: HTMLElement) {
      const open = sitesBox.hidden;
      sitesBox.hidden = !open;
      button.setAttribute("aria-expanded", String(open));
      if (open) await renderSites();
      else sitesRender++;
    },
  };
}

interface BrowserReviews {
  routePrefix: string;
  approval: HTMLElement;
  tool(name: string): HTMLButtonElement | null;
  visible(): boolean;
  current(): BrowserPageState | null;
  say(text: string, urgent?: boolean): void;
  fail(error: unknown): void;
}

const isSiteField = (field: { key?: string }) => Boolean(field && field.key === "site");
const isWarningField = (field: { key?: string }) => Boolean(field && field.key === "warning");

function approvalHtml(
  row: SurfaceReview,
  held: boolean,
  origin: string,
): { html: string; site: string; summary: string } {
  const doc = row.request.document,
    fields = doc.fields || [];
  const site = fields.find(isSiteField)?.value || origin;
  const remember = !fields.some(isWarningField) && /^https?:\/\//.test(site);
  const note = held
    ? '<p class="side-browser-approval-note">' +
      esc(globalThis.t.text("workbench.side-panel-browser.while-hold-page-step-wont-run-after-hand")) +
      "</p>"
    : !row.decisions.approve.available
      ? '<p class="side-browser-approval-note">' + esc(globalThis.say.text(row.decisions.approve.reason)) + "</p>"
      : "";
  const details = fields
    .filter((field) => !isSiteField(field))
    .map(
      (field) => "<dt>" + esc(reviewWordsText(field.label_text)) + "</dt><dd>" + esc(reviewFieldText(field)) + "</dd>",
    )
    .join("");
  const choices =
    held || !row.decisions.approve.available
      ? ""
      : remember
        ? browserButton("approve-once", globalThis.t.text("workbench.side-panel-browser.allow-once"), "secondary") +
          browserButton(
            "approve-site",
            globalThis.t.text("workbench.side-panel-browser.dont-ask-again-site"),
            "primary",
          )
        : browserButton("approve-once", globalThis.t.text("workbench.side-panel-browser.allow-once"), "primary");
  const summary = reviewWordsText(doc.summary_text);
  const html =
    '<h2 id="side-browser-approval-title" tabindex="-1">' +
    esc(globalThis.t.text("workbench.side-panel-browser.assistant-asks-confirm", { who: aiName(row.request.plugin_id) })) +
    "</h2>" +
    '<div class="side-browser-approval-copy" role="group" aria-labelledby="side-browser-approval-title" tabindex="0">' +
    note +
    "<p>" +
    esc(summary || globalThis.t.text("workbench.side-panel-browser.assistant-wants-act-page")) +
    "</p><dl>" +
    details +
    "</dl></div>" +
    '<div class="side-browser-actions-row">' +
    (row.decisions.reject.available
      ? browserButton("reject", globalThis.t.text("workbench.side-panel-browser.dont-allow"), "ghost")
      : "") +
    choices +
    "</div>";
  return { html, site, summary };
}

export function bindBrowserReviews({ routePrefix, approval, tool, visible, current, say, fail }: BrowserReviews) {
  let lastMode: BrowserControlMode = "person",
    lastWork: string | null = null,
    reviewRead = 0;
  let reviewing: string | null = null,
    reviewMode: string | null = null,
    reviewRow: SurfaceReview | null = null;
  let reviewTimer: ReturnType<typeof setTimeout> | undefined,
    readingReviews = false;
  const deciding = new Set<string>();

  const focusBrowserTab = () => {
    if (visible())
      document.querySelector<HTMLElement>("[data-side-block=browser] [data-side-fold]")?.focus({ preventScroll: true });
  };
  const paintApprovalBusy = () => {
    const busy = reviewing && deciding.has(reviewing) ? "true" : null;
    for (const choice of approval.querySelectorAll("[data-browser-action]")) choice.ariaDisabled = busy;
  };
  const watchReview = () => {
    clearTimeout(reviewTimer);
    if (
      !readingReviews &&
      visible() &&
      reviewRow &&
      (reviewRow.decisions.approve.available || reviewRow.decisions.reject.available)
    )
      reviewTimer = setTimeout(() => readReviews(true), 2000);
  };
  const renderApproval = (row: SurfaceReview | null) => {
    const state = current();
    reviewRow = row;
    const focused = approval.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
    if (!row) {
      if (focused) focusBrowserTab();
      approval.hidden = true;
      approval.innerHTML = "";
      reviewing = null;
      reviewMode = null;
      return;
    }
    const held = state?.control?.mode === "taken-over";
    const mode = JSON.stringify([held, row.decisions, row.request.reference.version]);
    const same = reviewing === row.request.review_id;
    if (same && reviewMode === mode) return;
    if (!same && focused) focusBrowserTab();
    const scroll =
      same && (!held || focused) ? approval.querySelector<HTMLElement>(".side-browser-approval-copy")!.scrollTop : 0;
    reviewing = row.request.review_id;
    reviewMode = mode;
    approval.dataset.reviewVersion = row.request.reference.version;
    approval.dataset.agentReviewItem = row.request.review_id;
    const { html, site, summary } = approvalHtml(row, held, state?.origin || "");
    approval.innerHTML = html;
    approval.dataset.site = site;
    approval.hidden = false;
    if (!same) window.molisCraft?.ask(approval);
    paintApprovalBusy();
    const copy = approval.querySelector<HTMLElement>(".side-browser-approval-copy")!;
    copy.scrollTop = scroll;
    if (same && focused) {
      const next = focused.dataset.browserAction ? tool(focused.dataset.browserAction) : copy;
      const fallback = copy.getClientRects().length ? copy : approval.querySelector("h2")!;
      (next?.getClientRects().length ? next : fallback).focus({ preventScroll: true });
    }
    if (!visible()) document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "browser" } }));
    say(globalThis.t.text("workbench.side-panel-browser.assistant-asks-confirm-what", { who: aiName(row.request.plugin_id), what: summary }), true);
  };
  /** `again`: after an answer, or while a card is in view, when nothing has said that something changed. */
  const readReviews = async (visibleOnly = false, again = visibleOnly) => {
    const read = ++reviewRead;
    clearTimeout(reviewTimer);
    readingReviews = true;
    let rows;
    try {
      rows = surfaceReviews(await attentionStore().reviews(routePrefix, again), "site");
    } catch {
      /* Keep the visible card when a read fails. */
    }
    if (read !== reviewRead) return;
    readingReviews = false;
    if (rows && (!visibleOnly || visible())) renderApproval(rows[0] || null);
    watchReview();
  };
  const follow = (state: BrowserPageState) => {
    const mode = state.control?.mode || "person",
      work = state.control?.work_id || null;
    if (mode === "assistant" && (lastMode !== "assistant" || work !== lastWork) && !visible())
      document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "browser" } }));
    const changed = mode !== lastMode || work !== lastWork;
    lastMode = mode;
    lastWork = work;
    if (changed && reviewRow) renderApproval(reviewRow);
    if (changed || !reviewRead) void readReviews(false, changed);
  };
  const decide = async (decision: "approve" | "reject", site?: string) => {
    const id = reviewing;
    if (!id || deciding.has(id)) return;
    const version = approval.dataset.reviewVersion;
    deciding.add(id);
    paintApprovalBusy();
    try {
      // W2-18-BROWSER-GRANT-01: the site is saved first; a refused save throws here, so the step is not approved.
      if (site) await setSite(site, "allow");
      const body = {
        review_id: id,
        version,
        decision,
        ...(decision === "approve" && !site ? { lifespan: "once" } : {}),
      };
      await molisWorkRequest(routePrefix + "/api/agent/reviews/decide", {
        body,
        fallback: globalThis.t.text("workbench.side-panel-browser.answer-was-not-sent"),
      });
      if (reviewing === id) renderApproval(null);
      void readReviews(false, true);
    } catch (error) {
      fail(error);
    } finally {
      deciding.delete(id);
      if (reviewing === id) paintApprovalBusy();
    }
  };
  document.addEventListener("molis-work:attention", () => void readReviews());
  return { follow, watchReview, decide };
}
