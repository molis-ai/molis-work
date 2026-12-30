import type { BrowserPageCapture, BrowserPicture } from "@molis-ai/molis-work-contracts/services/browser";
import type { SideShown } from "../reviews.js";
import { bindBrowserReviews, bindSites, createBrowserView, setSite } from "./chrome.js";
import { bindPageInput } from "./input.js";
import { createBrowserSocket, createFrameDrawer, type BrowserSession } from "./transport.js";

export { bindPageInput };

async function givePageToAssistant(session: BrowserSession): Promise<void> {
  try {
    const capture = (await session.post<{ capture: BrowserPageCapture }>("capture", {})).capture;
    const at = globalThis.t.text("common.generated.formatted", {
      value: { kind: "date", at: capture.captured_at, style: "datetime-with-seconds" },
    });
    const title =
      (capture.selection
        ? globalThis.t.text("workbench.side-panel-browser.selection-page")
        : globalThis.t.text("workbench.side-panel-browser.web-page-2")) +
      " · " +
      (capture.title || capture.origin);
    const head =
      globalThis.t.text("workbench.side-panel-browser.source-url", { url: capture.url }) +
      "\n" +
      globalThis.t.text("workbench.side-panel-browser.taken-side-panel-browser", { at });
    window.dispatchEvent(
      new CustomEvent("molis:assistant-message", {
        detail: {
          message_id: crypto.randomUUID(),
          purpose: "suggest",
          source: { surface: "browser", title: globalThis.t.text("workbench.side-panel-browser.side-panel-browser") },
          text: "",
          materials: [{ title, text: head + "\n\n" + capture.text, url: capture.url }],
        },
      }),
    );
    window.molisAnnounce?.(
      globalThis.t.text("workbench.side-panel-browser.handed-page-assistant-confirm-above-bar-put-input"),
    );
  } catch (error) {
    session.chrome.showError(error);
  }
}

async function handleBrowserClick(session: BrowserSession, event: MouseEvent): Promise<void> {
  // Checked by node type, not instanceof: a node first touched from a same-origin frame carries that frame's prototype.
  const source = event.target as Element | null;
  const target =
    source?.nodeType === 1 ? source.closest<HTMLElement>("[data-browser-action],[data-browser-download]") : null;
  if (!target) return;
  const { chrome, sendRaw, focusPage } = session;
  if (target.matches("[data-browser-download]")) {
    chrome.markDownloadSeen(target.dataset.browserDownload!);
    setTimeout(() => {
      if (session.state) chrome.renderSheet(session.state);
    }, 0);
    return;
  }
  const action = target.dataset.browserAction;
  if (action === "choose-engine" && session.submittedAddress !== null) {
    session.navigate(session.submittedAddress, target.dataset.scope);
    focusPage();
    return;
  }
  if (action === "cancel-search") {
    chrome.picker.hidden = true;
    session.submittedAddress = null;
    chrome.address.focus();
    return;
  }
  if (action === "back" || action === "forward") {
    sendRaw({ type: "history", delta: action === "back" ? -1 : 1 });
    return;
  }
  if (action === "reload" || action === "stop" || action === "popup-close") {
    sendRaw({ type: action });
    return;
  }
  if (action === "retry" || action === "restart") {
    sendRaw({ type: "restart" });
    return;
  }
  if (action === "dialog-accept" || action === "dialog-cancel") {
    sendRaw({
      type: "dialog",
      id: chrome.sheet.dataset.id!,
      accept: action === "dialog-accept",
      prompt_text: chrome.sheet.querySelector<HTMLInputElement>("[data-browser-prompt]")?.value,
    });
    focusPage();
    return;
  }
  if (action === "file-cancel") {
    sendRaw({ type: "file-chooser-cancel", id: chrome.sheet.dataset.id! });
    focusPage();
    return;
  }
  if (action === "file-pick") {
    if (!session.state?.file_chooser || session.state.file_chooser.id !== chrome.sheet.dataset.id) return;
    session.fileChoice = { id: session.state.file_chooser.id, origin: session.state.origin, url: session.state.url };
    chrome.fileInput.value = "";
    chrome.fileInput.click();
    return;
  }
  if (action === "download-dismiss") {
    chrome.markDownloadSeen(chrome.sheet.dataset.id!);
    chrome.renderSheet(session.state!);
    return;
  }
  if (action === "give") {
    await givePageToAssistant(session);
    return;
  }
  if (action === "takeover" || action === "handback") {
    sendRaw({ type: action });
    document.dispatchEvent(
      new CustomEvent("molis:side-browser-control", {
        detail: { action, project_id: session.projectId, session_id: session.state?.control?.work_id || null },
      }),
    );
    if (action === "handback")
      window.molisAnnounce?.(globalThis.t.text("workbench.side-panel-browser.handed-back-assistant-looks-page-again-before-going"));
    return;
  }
  if (action === "approve-once" || action === "reject" || action === "approve-site") {
    if (!event.isTrusted) return;
    await session.decide(
      action === "reject" ? "reject" : "approve",
      action === "approve-site" ? session.approval.dataset.site : undefined,
    );
    return;
  }
  if (action === "sites") {
    await session.toggleSites(target);
    return;
  }
  if (action === "sites-retry") {
    await session.renderSites();
    return;
  }
  if (action === "site-allow" || action === "site-block" || action === "site-forget") {
    try {
      await setSite(
        target.dataset.scope!,
        action === "site-allow" ? "allow" : action === "site-block" ? "block" : "forget",
      );
      await session.renderSites();
    } catch (error) {
      chrome.showError(error);
    }
  }
}

async function uploadChosenFiles(session: BrowserSession): Promise<void> {
  const files = [...(session.chrome.fileInput.files || [])],
    choice = session.fileChoice;
  session.fileChoice = null;
  if (!files.length || !choice) return;
  try {
    const encoded = await Promise.all(
      files.map(
        (file) =>
          new Promise<{ name: string; data: string }>((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => resolve({ name: file.name, data: String(reader.result).split(",")[1] || "" });
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(file);
          }),
      ),
    );
    if (
      choice.id !== session.state?.file_chooser?.id ||
      choice.origin !== session.state.origin ||
      choice.url !== session.state.url
    )
      throw new Error(globalThis.t.text("workbench.side-panel-browser.files-were-not-given-page"));
    await session.post("upload", { chooser_id: choice.id, files: encoded });
    window.molisAnnounce?.(
      globalThis.t.text("workbench.side-panel-browser.gave-count-file-s-page", { count: files.length }),
    );
  } catch (error) {
    session.chrome.showError(error);
  }
  session.focusPage();
}

function bindBrowserDom(
  session: BrowserSession,
  ready: () => boolean,
  viewport: () => { width: number; height: number; dpr: number },
  onShown: (detail: SideShown<{ url?: string }>["detail"]) => void,
): void {
  const { root, chrome, sendRaw, focusPage, navigate } = session;
  const more = root.querySelector<HTMLButtonElement>("[data-browser-more]");
  more?.addEventListener("click", () => {
    const expanded = more.closest("form")!.toggleAttribute("data-expanded");
    more.setAttribute("aria-expanded", String(expanded));
  });
  root.querySelector("[data-browser-recent]")?.addEventListener("click", () => {
    const url = chrome.lastVisit();
    if (url) navigate(url);
  });
  root.addEventListener("submit", (event) => {
    event.preventDefault();
    navigate(chrome.address.value);
    chrome.address.blur();
    focusPage();
  });
  chrome.address.addEventListener("input", () => {
    chrome.picker.hidden = true;
    session.submittedAddress = null;
  });
  chrome.address.addEventListener("focus", () => chrome.address.select());
  chrome.address.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && session.state) {
      chrome.address.value = session.state.url || "";
      event.stopPropagation();
      event.preventDefault();
      focusPage();
    }
  });
  root.addEventListener("click", (event) => void handleBrowserClick(session, event));
  chrome.fileInput.addEventListener("change", () => void uploadChosenFiles(session));
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (ready() && chrome.view.clientWidth) sendRaw({ type: "resize", viewport: viewport() });
      if (session.state) chrome.renderControl(session.state);
    }, 120);
  }).observe(chrome.view);
  document.addEventListener("molis:side-shown", (event) => {
    const { detail } = event as SideShown<{ url?: string }>;
    if (detail?.tab === "browser") onShown(detail);
  });
}

function mountBrowser() {
  const root = document.querySelector<HTMLElement>("[data-browser]"),
    projectId = document.body.dataset.projectId;
  if (!root || !projectId) return;
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const chrome = createBrowserView(root, projectId);
  const canvas = $<HTMLCanvasElement>("[data-browser-canvas]"),
    keys = $<HTMLTextAreaElement>("[data-browser-keys]");
  const approval = $("[data-browser-approval]"),
    sitesBox = $("[data-browser-sites]");
  const routePrefix = document.body.dataset.routePrefix || "/projects/" + encodeURIComponent(projectId);
  let shown = false;
  const visible = () => shown && document.visibilityState === "visible";
  const viewport = () => {
    const rect = chrome.view.getBoundingClientRect();
    return {
      width: Math.max(240, Math.floor(rect.width)),
      height: Math.max(200, Math.floor(rect.height)),
      dpr: Math.min(2, Math.max(1, devicePixelRatio || 1)),
    };
  };
  const session: BrowserSession = {
    root,
    projectId,
    chrome,
    approval,
    state: null,
    submittedAddress: null,
    fileChoice: null,
    sendRaw: () => {},
    navigate: () => {},
    post: <T>(path: string, body: unknown) =>
      molisWorkRequest<T>("/projects/" + encodeURIComponent(projectId) + "/api/browser/" + path, {
        body: body || {},
        fallback: globalThis.t.text("workbench.side-panel-browser.that-did-not-finish"),
      }),
    focusPage: () => {},
    decide: async () => {},
    renderSites: async () => {},
    toggleSites: async () => {},
  };
  const current = () => session.state;
  const fail = chrome.showError;
  const { follow, watchReview, decide } = bindBrowserReviews({
    routePrefix,
    approval,
    visible,
    current,
    fail,
  });
  const { renderSites, toggle } = bindSites(sitesBox, current, fail);
  let ws: ReturnType<typeof createBrowserSocket>;
  const { copied, lifted, invalidateCopy, focusPage } = bindPageInput({
    root,
    canvas,
    view: chrome.view,
    cover: chrome.cover,
    keys,
    current,
    connected: () => ws.isConnected(),
    sendRaw: (msg) => ws.sendRaw(msg),
    fail,
    picture: async (key) => {
      const { name, mime, bytes_base64 } = (await session.post<{ picture: BrowserPicture }>("picture", { key })).picture;
      return new File([Uint8Array.from(atob(bytes_base64), (char) => char.charCodeAt(0))], name, { type: mime });
    },
  });
  ws = createBrowserSocket({
    root,
    projectId,
    session,
    drawFrame: createFrameDrawer(canvas),
    viewport,
    visible,
    isShown: () => shown,
    follow,
    watchReview,
    copied,
    lifted,
    invalidateCopy,
    fail,
  });
  session.sendRaw = ws.sendRaw;
  session.navigate = ws.navigate;
  session.focusPage = focusPage;
  session.decide = decide;
  session.renderSites = renderSites;
  session.toggleSites = toggle;

  document.addEventListener("visibilitychange", ws.syncVisible);
  ws.connect();
  bindBrowserDom(session, ws.isReady, viewport, (detail) => {
    const now = detail.open !== false,
      came = now && !shown;
    shown = now;
    if (came) {
      ws.connect();
      ws.attach();
    }
    if (now && detail?.target?.url) ws.navigate(detail.target.url);
    ws.syncVisible();
  });
}

mountBrowser();
