import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { BrowserPageProblem, BrowserPageState } from "@molis-ai/molis-work-contracts/services/browser";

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
const problemText = (fault: BrowserPageProblem | null) => {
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
          if (fault.error_text) return globalThis.t.text("workbench.side-panel-browser.problem-load-other", { detail: fault.error_text });
        default:
          return globalThis.t.text("workbench.side-panel-browser.problem-load-unreachable");
      }
    default:
      return globalThis.t.text("workbench.side-panel-browser.problem-load-unreachable");
  }
};

/** Address bar, status announcements and controls rendered from the page's current state. */
export function createBrowserView(root: HTMLElement, projectId: string) {
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const view = $("[data-browser-view]"),
    address = $<HTMLInputElement>("[data-browser-address]");
  const cover = $("[data-browser-cover]"),
    coverCopy = $("[data-browser-cover-copy]"),
    strip = $("[data-browser-strip]"),
    sheet = $("[data-browser-sheet]");
  const control = $("[data-browser-control]"),
    live = root.querySelector<HTMLElement>("[data-browser-live]"),
    marker = $("[data-browser-marker]"),
    fileInput = $<HTMLInputElement>("[data-browser-file]");
  const picker = $("[data-search-picker]");
  let announced = "",
    announcedUrgent = false,
    alertHeld = false;

  // An alert stays until the next alert or the person's own next click or key: a polite line that comes meanwhile
  // (the page finishing, the Assistant's step) is dropped, not queued; the next render says it again if still true.
  // Said by the page's one announcer (U-S), an alert in its urgent region; the panel keeps no region of its own.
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
    Boolean(target && typeof (target as Element).closest === "function" && (target as Element).closest("[data-browser-live]"));
  // Capture phase, so the click that triggers a refusal frees the old alert before the new one is said. These live
  // as long as root, like the panel's other listeners: the script runs once per document and root is never replaced.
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
  const tool = (name: string) => $<HTMLButtonElement>('[data-browser-action="' + name + '"]');
  const render = (state: BrowserPageState) => {
    tool("back").disabled = !state.can_go_back;
    tool("forward").disabled = !state.can_go_forward;
    tool("reload").hidden = state.loading;
    tool("stop").hidden = !state.loading;
    tool("give").disabled = !state.url;
    if (document.activeElement !== address && picker.hidden) address.value = state.url || "";
    $("[data-browser-lock]").hidden = !state.secure;
    $("[data-browser-identity]").hidden = state.secure;
    $("[data-browser-address-field]").title = state.origin
      ? (state.secure
          ? globalThis.t.text("workbench.side-panel-browser.secure-connection") + " · "
          : globalThis.t.text("workbench.side-panel-browser.connection-not-encrypted") + " · ") + state.origin
      : "";
    view.setAttribute(
      "aria-label",
      state.title || state.origin
        ? globalThis.t.text("workbench.side-panel-browser.named-page", { title: state.title || state.origin })
        : globalThis.t.text("workbench.side-panel-browser.web-page"),
    );
    // What covers the page: a problem that leaves nothing to show, or the start page.
    const fault = state.problem;
    const faultText = problemText(fault);
    const blank = !state.url && !state.loading;
    if (fault && (state.status === "unavailable" || state.status === "stopped" || state.status === "crashed")) {
      cover.hidden = false;
      const action =
        fault.code === "browser.not_found"
          ? browserButton("retry", globalThis.t.text("common.control.retry"))
          : fault.code === "browser.page_crashed"
            ? browserButton("reload", globalThis.t.text("workbench.side-panel-browser.reload"))
            : browserButton("restart", globalThis.t.text("workbench.side-panel-browser.restart-browser"));
      coverCopy.innerHTML =
        '<p class="side-browser-cover-title">' +
        esc(
          fault.code === "browser.not_found"
            ? globalThis.t.text("workbench.side-panel-browser.no-browser-available")
            : fault.code === "browser.page_crashed"
              ? globalThis.t.text("workbench.side-panel-browser.page-crashed")
              : globalThis.t.text("workbench.side-panel-browser.browser-not-running"),
        ) +
        "</p><p>" +
        esc(faultText) +
        "</p>" +
        action;
      say(faultText, true);
    } else if (state.status === "starting") {
      cover.hidden = false;
      coverCopy.innerHTML =
        '<p class="side-browser-cover-title">' + esc(globalThis.t.text("workbench.side-panel-browser.starting-browser")) + "</p>";
    } else if (blank) {
      cover.hidden = false;
      coverCopy.innerHTML =
        '<p class="side-browser-cover-title">' +
        esc(globalThis.t.text("workbench.side-panel-browser.enter-address-above-start-browsing")) +
        "</p><p>" +
        esc(globalThis.t.text("workbench.side-panel-browser.sign-ins-here-separate-own-browser-site-sign")) +
        (state.engine
          ? "</p><p>" + esc(globalThis.t.text("workbench.side-panel-browser.using-name-computer", { name: state.engine }))
          : "") +
        "</p>";
    } else cover.hidden = true;
    // The strip above the page: a page problem the page still shows behind, or the window a page opened.
    if (fault && cover.hidden) {
      strip.hidden = false;
      strip.dataset.tone = "problem";
      strip.innerHTML =
        "<p>" +
        esc(faultText) +
        "</p>" +
        (fault.code === "browser.load_failed" ? browserButton("reload", globalThis.t.text("workbench.side-panel-browser.refresh")) : "");
      say(faultText, true);
    } else if (state.popup_depth > 0) {
      strip.hidden = false;
      strip.dataset.tone = "popup";
      strip.innerHTML =
        "<p>" +
        esc(globalThis.t.text("workbench.side-panel-browser.window-page-opened-example-sign-closing-returns-original")) +
        "</p>" +
        browserButton("popup-close", globalThis.t.text("workbench.side-panel-browser.close-return"));
    } else {
      strip.hidden = true;
      strip.innerHTML = "";
    }
    renderSheet(state);
    renderControl(state);
    // A page that failed to load is announced by its problem above, never as opened.
    if (state.status === "ready" && !state.loading && state.title && !fault)
      say(globalThis.t.text("workbench.side-panel-browser.opened-title", { title: state.title }));
  };
  const renderSheet = (state: BrowserPageState) => {
    const dialog = state.dialog,
      chooser = state.file_chooser,
      download = [...state.downloads].reverse().find((item) => item.state === "completed" && !seenDownloads.has(item.id));
    if (dialog) {
      const title =
        {
          alert: globalThis.t.text("workbench.side-panel-browser.message-page"),
          confirm: globalThis.t.text("workbench.side-panel-browser.page-asks-confirm"),
          prompt: globalThis.t.text("workbench.side-panel-browser.page-asks-input"),
          beforeunload: globalThis.t.text("workbench.side-panel-browser.leave-page"),
        }[dialog.type] || globalThis.t.text("workbench.side-panel-browser.message-page");
      sheet.innerHTML =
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
      sheet.dataset.kind = "dialog";
      sheet.dataset.id = dialog.id;
      sheet.hidden = false;
    } else if (chooser) {
      sheet.innerHTML =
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
      sheet.dataset.kind = "file";
      sheet.dataset.id = chooser.id;
      sheet.hidden = false;
      fileInput.multiple = !!chooser.multiple;
    } else if (download) {
      sheet.innerHTML =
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
      sheet.dataset.kind = "download";
      sheet.dataset.id = download.id;
      sheet.hidden = false;
    } else {
      sheet.hidden = true;
      sheet.innerHTML = "";
      delete sheet.dataset.kind;
    }
  };
  const seenDownloads = new Set<string>();
  const renderControl = (state: BrowserPageState) => {
    const mode = state.control?.mode || "person",
      activity = state.control?.activity;
    if (mode === "assistant") {
      control.hidden = false;
      control.dataset.mode = mode;
      control.innerHTML =
        "<p><strong>" +
        esc(globalThis.t.text("workbench.side-panel-browser.assistant-working-here")) +
        "</strong> · " +
        esc(activity?.summary || state.origin) +
        "</p>" +
        browserButton("takeover", globalThis.t.text("workbench.side-panel-browser.take-over"));
      if (activity?.point) {
        const scaleX = view.clientWidth / (state.viewport.width || 1),
          scaleY = view.clientHeight / (state.viewport.height || 1);
        marker.style.left = activity.point.x * scaleX + "px";
        marker.style.top = activity.point.y * scaleY + "px";
        marker.hidden = false;
      } else marker.hidden = true;
      say(activity?.summary || globalThis.t.text("workbench.side-panel-browser.assistant-working-here"));
    } else if (mode === "taken-over") {
      control.hidden = false;
      control.dataset.mode = mode;
      marker.hidden = true;
      control.innerHTML =
        "<p>" +
        esc(globalThis.t.text("workbench.side-panel-browser.have-taken-over-assistant-paused")) +
        "</p>" +
        browserButton("handback", globalThis.t.text("workbench.side-panel-browser.hand-back-assistant"), "primary");
    } else {
      control.hidden = true;
      control.innerHTML = "";
      marker.hidden = true;
    }
  };
  return {
    view,
    address,
    picker,
    cover,
    sheet,
    fileInput,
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
