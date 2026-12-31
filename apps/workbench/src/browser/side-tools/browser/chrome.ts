import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isLoopbackHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import type {
  BrowserControlMode,
  BrowserPageProblem,
  BrowserPageState,
} from "@molis-ai/molis-work-contracts/services/browser";
import { attentionStore } from "../../attention-store.js";
import { bindReviewCard } from "../review-card.js";
import { aiName, surfaceReviews, type SurfaceReview } from "../reviews.js";
import type { PagePlace } from "./pages.js";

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

/** The address while nobody is at it: where it leads, without what the mark beside it says already. */
export const atRest = (url: string): string => url.replace(/^https?:\/\//u, "").replace(/^([^/?#]+)\/$/u, "$1");

interface ChromeElements {
  view: HTMLElement;
  bar: HTMLElement;
  address: HTMLInputElement;
  cover: HTMLElement;
  coverCopy: HTMLElement;
  strip: HTMLElement;
  sheet: HTMLElement;
  control: HTMLElement;
  controlAnswers: HTMLElement;
  canvas: HTMLElement;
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
): string {
  const fault = state.problem;
  const faultText = problemText(fault);
  const blank = !state.url && !state.loading;
  let spoken = "";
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
    spoken = faultText;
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
      "</p><details" + (els.coverCopy.querySelector("details[open]") ? " open" : "") + "><summary>" +
      esc(globalThis.t.text("workbench.side-panel-browser.sign-in-separate")) + "</summary><p>" +
      esc(globalThis.t.text("workbench.side-panel-browser.sign-ins-here-separate-own-browser-site-sign")) +
      (state.engine
        ? "</p><p>" + esc(globalThis.t.text("workbench.side-panel-browser.using-name-computer", { name: state.engine }))
        : "") +
      "</p></details>";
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
    spoken = faultText;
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
  return spoken;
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
      (state.conversation_id ? "?conversation=" + encodeURIComponent(state.conversation_id) : "") +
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

interface ControlLine { readonly mode: "assistant" | "you" | "look"; readonly title: string; readonly sub: string; readonly answer: string }

/** Who has the page and what comes next, in one line under it; nothing while it is simply the person's to use. */
function controlLine(state: BrowserPageState, place: PagePlace): ControlLine | null {
  const { mode, activity, plugin_id } = state.control, waits = state.awaited_by;
  const you = globalThis.t.text("workbench.side-panel-browser.you-have-it");
  if (mode === "assistant") {
    const who = aiName(plugin_id);
    if (state.control.elsewhere) return {
      mode, title: globalThis.t.text("workbench.side-panel-browser.at-something-else", { who }), sub: globalThis.t.text("workbench.side-panel-browser.yours-meanwhile"),
      answer: browserButton("takeover", globalThis.t.text("workbench.side-panel-browser.take-over")),
    };
    return {
      mode,
      title: state.laid_out === "phone" ? globalThis.t.text("workbench.side-panel-browser.looks-as-phone", { who })
        : state.laid_out === "desktop" ? globalThis.t.text("workbench.side-panel-browser.looks-as-desktop", { who })
          : globalThis.t.text("workbench.side-panel-browser.assistant-working-here", { who }),
      sub: activity?.summary || state.origin,
      answer: browserButton("takeover", globalThis.t.text("workbench.side-panel-browser.take-over")),
    };
  }
  if (mode === "taken-over") return {
    mode: "you", title: you,
    sub: waits ? globalThis.t.text("workbench.side-panel-browser.looks-again-after") : globalThis.t.text("workbench.side-panel-browser.left-alone-until"),
    answer: browserButton("handback", globalThis.t.text("workbench.side-panel-browser.hand-back-assistant"), "primary"),
  };
  if (waits) return {
    mode: "you", title: you, sub: globalThis.t.text("workbench.side-panel-browser.comes-after-pause", { who: aiName(waits.plugin_id) }),
    answer: browserButton("handback", globalThis.t.text("workbench.side-panel-browser.let-in")),
  };
  return place.elsewhere ? {
    mode: "look", title: place.name, answer: "",
    sub: place.own ? globalThis.t.text("workbench.side-panel-browser.ai-only-looks") : globalThis.t.text("workbench.side-panel-browser.other-conversation-page"),
  } : null;
}

function paintBrowserControl(els: ChromeElements, state: BrowserPageState, place: PagePlace): string {
  const line = controlLine(state, place), point = state.control.mode === "assistant" ? state.control.activity?.point : null;
  els.control.hidden = !line;
  if (line) {
    els.control.dataset.mode = line.mode;
    els.control.querySelector("b")!.textContent = line.title;
    els.control.querySelector("small")!.textContent = line.sub;
    const answers = (place.elsewhere ? browserButton("page-back", globalThis.t.text("workbench.side-panel-browser.back-to-page"), "ghost") : "") + line.answer;
    // Drawn again only when they are others: a button the person is on keeps the focus.
    if (els.controlAnswers.dataset.as !== answers) { els.controlAnswers.dataset.as = answers; els.controlAnswers.innerHTML = answers; }
  }
  els.marker.hidden = !point;
  if (point) {
    const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = els.canvas;
    els.marker.style.left = offsetLeft + (point.x * offsetWidth) / (state.viewport.width || 1) + "px";
    els.marker.style.top = offsetTop + (point.y * offsetHeight) / (state.viewport.height || 1) + "px";
  }
  return line?.mode === "assistant" && !state.control.elsewhere ? line.sub || line.title : "";
}

/** Address bar, status announcements and controls rendered from the page's current state. */
export function createBrowserView(root: HTMLElement, projectId: string) {
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const tool = (name: string) => $<HTMLButtonElement>('[data-browser-action="' + name + '"]');
  const els: ChromeElements = {
    view: $("[data-browser-view]"),
    bar: $("[data-browser-bar]"),
    address: $<HTMLInputElement>("[data-browser-address]"),
    cover: $("[data-browser-cover]"),
    coverCopy: $("[data-browser-cover-copy]"),
    strip: $("[data-browser-strip]"),
    sheet: $("[data-browser-sheet]"),
    control: $("[data-browser-control]"),
    controlAnswers: $("[data-browser-control-answers]"),
    canvas: $("[data-browser-canvas]"),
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
  let lastFault = "",
    lastControl = "",
    lastOpened = "";
  let place = (): PagePlace => ({ name: "", own: true, elsewhere: false });

  const clearError = () => {
    if (!live) return;
    live.innerHTML = "";
    live.hidden = true;
  };
  const showError = (error: unknown, fallback?: string, saved?: string) => {
    const fallbackText = fallback ?? globalThis.t.text("workbench.side-panel-browser.that-did-not-finish");
    const text = molisWorkRequest.text(error, fallbackText);
    if (live) {
      live.hidden = !text;
      if (text) {
        molisWorkRequest.show(live, error, fallbackText);
        if (saved) live.prepend(saved, " ");
      }
      else live.innerHTML = "";
    }
    const line = saved ? `${saved} ${text}` : text;
    if (line) window.molisAnnounce?.(line, { urgent: true });
  };
  const inLive = (target: EventTarget | null) =>
    Boolean(
      target && typeof (target as Element).closest === "function" && (target as Element).closest("[data-browser-live]"),
    );
  root.addEventListener(
    "pointerdown",
    (event) => {
      if (inLive(event.target)) return;
      clearError();
    },
    true,
  );
  root.addEventListener(
    "keydown",
    (event) => {
      if (["Shift", "Control", "Alt", "Meta"].includes(event.key) || inLive(event.target)) return;
      clearError();
    },
    true,
  );

  const renderSheet = (state: BrowserPageState) => paintBrowserSheet(els, projectId, seenDownloads, state);
  const renderControl = (state: BrowserPageState) => {
    const said = paintBrowserControl(els, state, place());
    if (said && said !== lastControl) window.molisAnnounce?.(said);
    lastControl = said;
  };
  // Only this workbench instance's last successfully loaded page. No browser history or URLs on disk.
  const recent = root.querySelector<HTMLButtonElement>("[data-browser-recent]");
  let lastVisit = "";
  const render = (state: BrowserPageState) => {
    if (state.laid_out) els.view.dataset.laidOut = state.laid_out;
    else delete els.view.dataset.laidOut;
    tool("back").disabled = !state.can_go_back;
    tool("forward").disabled = !state.can_go_forward;
    tool("reload").hidden = state.loading;
    tool("stop").hidden = !state.loading;
    tool("give").disabled = !state.url;
    els.address.dataset.url = state.url;
    // What the person is typing there stays until it is sent, also while they are on their way to a button beside it.
    const active = document.activeElement, typing = active === els.address || els.address.dataset.typed !== undefined && els.bar.contains(active);
    if (!typing && els.picker.hidden) { delete els.address.dataset.typed; els.address.value = atRest(state.url); }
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
    if (recent) {
      if (state.status === "ready" && !state.loading && !state.problem && state.url && URL.canParse(state.url)) {
        const url = new URL(state.url);
        if ((url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password && !url.search && !url.hash) {
          lastVisit = url.href;
          recent.querySelector("b")!.textContent = state.title || url.host;
          recent.title = url.href;
        }
      }
      recent.hidden = !lastVisit || !!state.url || state.loading || !!state.problem || state.status !== "ready";
    }
    const faultLine = paintBrowserCover(els, state);
    if (faultLine && faultLine !== lastFault) window.molisAnnounce?.(faultLine, { urgent: true });
    lastFault = faultLine;
    renderSheet(state);
    renderControl(state);
    const opened =
      state.status === "ready" && !state.loading && state.title && !state.problem
        ? globalThis.t.text("workbench.side-panel-browser.opened-title", { title: state.title })
        : "";
    if (opened && opened !== lastOpened) window.molisAnnounce?.(opened);
    if (opened || state.loading || state.problem) lastOpened = opened;
  };

  return {
    lastVisit: () => lastVisit,
    view: els.view,
    bar: els.bar,
    address: els.address,
    picker: els.picker,
    cover: els.cover,
    sheet: els.sheet,
    fileInput: els.fileInput,
    tool,
    showError,
    render,
    renderSheet,
    renderControl,
    /** Where the page on show stands among the others, asked as the line under it is drawn. */
    placed(ask: () => PagePlace) { place = ask; },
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
  molisWorkRequest<{ sites: Site[] }>(sitesUrl, {
    body: { scope, decision },
    fallback: globalThis.t.text("workbench.side-panel-browser.not-saved"),
  });

/** Whether a page is one this computer serves. The person is asked about each step there only once they said so, or in a cautious project. */
const servedHere = (origin: string) => !!origin && isLoopbackHostname(new URL(origin).hostname);

/** How a page this computer serves is acted on here. A cautious project asks about each step whatever the switch says, which is every project's. */
interface LocalPages { readonly unasked: boolean; readonly cautious: boolean }

function sitesMarkup(here: string, rows: Site[], enabled: boolean, localPages: LocalPages): string {
  const mine = rows.find((row) => row.scope === here);
  const local = !mine && servedHere(here);
  const label = (row: Site) =>
    row.decision === "allow"
      ? globalThis.t.text("workbench.side-panel-browser.routine-actions-allowed")
      : globalThis.t.text("workbench.side-panel-browser.blocked-looking-acting");
  const others = rows.filter((row) => row.scope !== here);
  return (
    "<h2>" +
    esc(globalThis.t.text("workbench.side-panel-browser.what-assistant-may-do-sites")) +
    "</h2>" +
    (here
      ? "<p data-browser-here>" +
        esc(here) +
        " · " +
        esc(
          mine
            ? label(mine)
            : globalThis.t.text(
                local && localPages.unasked
                  ? localPages.cautious ? "workbench.side-panel-browser.local-pages-cautious" : "workbench.side-panel-browser.local-pages-state"
                  : "workbench.side-panel-browser.asks-before-every-action",
              ),
        ) +
        "</p>" +
        (local
          ? '<label class="side-browser-toggle"><input type="checkbox" data-browser-local' +
            (localPages.unasked ? " checked" : "") +
            "> " +
            esc(globalThis.t.text("workbench.side-panel-browser.local-pages-label")) +
            '</label><p class="side-browser-cover-copy">' +
            esc(globalThis.t.text("workbench.side-panel-browser.local-pages-hint")) +
            "</p>"
          : "") +
        '<div class="side-browser-actions-row">' +
        (!local && mine?.decision !== "allow"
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
  projectId: string,
  sitesBox: HTMLElement,
  current: () => BrowserPageState | null,
  fail: (error: unknown, fallback?: string) => void,
) {
  let sitesRender = 0;
  const readLocalPages = async (): Promise<LocalPages> => {
    const [{ unasked }, { tier }] = await Promise.all([
      molisWorkRequest<{ unasked: boolean }>("/api/browser/local-pages"),
      molisWorkRequest<{ tier: string }>("/api/settings/authorizations/command-tier?" + new URLSearchParams({ project: projectId })),
    ]);
    return { unasked, cautious: tier === "cautious" };
  };
  const renderSites = async () => {
    const here = current()?.origin || "",
      request = ++sitesRender;
    let rows: Site[], enabled: boolean, localPages: LocalPages;
    try {
      rows = (await molisWorkRequest<{ sites: Site[] }>(sitesUrl)).sites || [];
      enabled = (await molisWorkRequest<{ enabled: boolean }>("/api/browser/ai")).enabled !== false;
      localPages = servedHere(here) ? await readLocalPages() : { unasked: false, cautious: false };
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
    sitesBox.innerHTML = sitesMarkup(here, rows, enabled, localPages);
  };
  sitesBox.addEventListener("change", async (event) => {
    const target = event.target as HTMLInputElement | null;
    if (target?.nodeType === 1 && target.matches("input[data-browser-local]")) {
      const unasked = target.checked;
      try {
        await molisWorkRequest("/api/browser/local-pages", { body: { unasked } });
      } catch (error) {
        target.checked = !unasked;
        fail(error, globalThis.t.text("workbench.side-panel-browser.not-saved"));
        return;
      }
      await renderSites();
      window.molisAnnounce?.(sitesBox.querySelector("[data-browser-here]")?.textContent ?? "");
      sitesBox.querySelector<HTMLElement>("input[data-browser-local]")?.focus();
      return;
    }
    if (target?.nodeType !== 1 || !target.matches("input[data-browser-ai]")) return;
    const enabled = target.checked;
    try {
      await molisWorkRequest("/api/browser/ai", { body: { enabled } });
    } catch (error) {
      target.checked = !enabled;
      fail(error, globalThis.t.text("workbench.side-panel-browser.not-saved"));
      return;
    }
    window.molisAnnounce?.(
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
  visible(): boolean;
  current(): BrowserPageState | null;
  /** The session whose steps are asked about here: that of the conversation whose page is on show. Null: nobody's. */
  session(): string | null;
  fail(error: unknown, fallback?: string, saved?: string): void;
}

const fieldOf = (row: SurfaceReview, key: string) => (row.request.document.fields || []).find((field) => field.key === key);

/** The browser's approval card: the page's site can be allowed for good, unless this step carries a warning of its own. */
export function bindBrowserReviews({ routePrefix, approval, visible, current, session, fail }: BrowserReviews) {
  let lastMode: BrowserControlMode = "person",
    lastWork: string | null = null,
    away = false,
    quiet = false,
    askedFor: string | null = null;
  const siteOf = (row: SurfaceReview) => fieldOf(row, "site")?.value || current()?.origin || "";
  const card = bindReviewCard({
    tab: "browser",
    approval,
    routePrefix,
    answerAttribute: "data-browser-action",
    visible,
    held: () =>
      current()?.control?.mode === "taken-over"
        ? globalThis.t.text("workbench.side-panel-browser.while-hold-page-step-wont-run-after-hand")
        : "",
    // Another conversation's step is asked about where that conversation is.
    read: async (again) => {
      const rows = surfaceReviews(await attentionStore().reviews(routePrefix, again), "site");
      return rows.filter((row) => row.request.run?.session_id === session());
    },
    omits: (field) => field.key === "site",
    lasting: (row) =>
      !fieldOf(row, "warning") && /^https?:\/\//.test(siteOf(row))
        ? { action: "approve-site", label: globalThis.t.text("workbench.side-panel-browser.dont-ask-again-site") }
        : null,
    watches: true,
    drawn: (row, summary) => {
      approval.dataset.site = siteOf(row);
      window.molisAnnounce?.(
        globalThis.t.text("workbench.side-panel-browser.assistant-asks-confirm-what", {
          who: aiName(row.request.plugin_id),
          what: summary,
        }),
        { urgent: true },
      );
    },
    fail,
  });
  return {
    watchReview: card.watch,
    /** The person went to another page: that AI is at work there is no news, and opens nothing. */
    quietly: () => { quiet = true; },
    /** The conversation on show may be in another session than before. */
    recheck: () => { if (session() !== askedFor) { askedFor = session(); void card.refresh(); } },
    follow: (state: BrowserPageState) => {
      const mode = state.control?.mode || "person",
        work = state.control?.work_id || null;
      // In sight already it takes its room too, unless it only goes on from where the person handed it back. One that comes back to its page from
      // something else is no news either: a panel put away meanwhile stays away.
      if (mode === "assistant" && (lastMode !== "assistant" || work !== lastWork) && !(away && work === lastWork) && !quiet && (lastMode !== "taken-over" || !visible()))
        document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "browser", roomy: true } }));
      const changed = mode !== lastMode || work !== lastWork;
      lastMode = mode;
      lastWork = work;
      away = state.control?.elsewhere === true;
      quiet = false;
      if (changed) card.redraw();
      if (changed || !card.everRead) void card.refresh(changed);
    },
    // W2-18-BROWSER-GRANT-01: the site is saved first; a refused save throws there, so the step is not approved.
    decide: (decision: "approve" | "reject", site?: string) =>
      card.decide(decision, decision === "approve" && !site ? { lifespan: "once" } : {}, decision === "approve" && site ? {
        fallback: globalThis.t.text("workbench.side-panel-browser.site-permission-unconfirmed"),
        async save() {
          const receipt = await setSite(site, "allow");
          if (!Array.isArray(receipt?.sites)) return;
          const grants = receipt.sites.filter(row => row?.scope === site);
          if (grants.length !== 1 || grants[0]?.decision !== "allow") return;
          return globalThis.t.text("workbench.side-panel-browser.site-permission-saved", { site });
        },
      } : undefined),
  };
}
