import type {
  BrowserClientMessage,
  BrowserServerMessage,
  BrowserPageState,
  BrowserPageCapture,
} from "@molis-ai/molis-work-contracts/services/browser";
import type { SideShown } from "../events.js";
import { browserButton, createBrowserView } from "./chrome.js";
import { bindPageInput } from "./input.js";
import { bindBrowserReviews } from "./reviews.js";
import { bindSites, setSite } from "./sites.js";

function mountBrowser() {
  const root = document.querySelector<HTMLElement>("[data-browser]"),
    projectId = document.body.dataset.projectId;
  if (!root || !projectId) return;
  const readText = globalThis.t.text;
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const { view, address, picker, cover, sheet, fileInput, tool, say, showError, render, renderSheet, renderControl, markDownloadSeen } =
    createBrowserView(root, projectId);
  const canvas = $<HTMLCanvasElement>("[data-browser-canvas]"),
    keys = $<HTMLTextAreaElement>("[data-browser-keys]");
  const ctx = canvas.getContext("2d")!;
  let socket: WebSocket | null = null,
    ready = false,
    state: BrowserPageState | null = null;
  let shown = false,
    retry = 0,
    reconnectPending = false,
    retryTimer: ReturnType<typeof setTimeout> | undefined;
  let pending: ArrayBuffer | null = null,
    drawing = false;
  let queuedAddress: { input: string; engine?: string } | null = null,
    attached = false;
  let fileChoice: { id: string; origin: string; url: string } | null = null;
  const routePrefix = document.body.dataset.routePrefix || "/projects/" + encodeURIComponent(projectId);
  const approval = $("[data-browser-approval]"),
    sitesBox = $("[data-browser-sites]");
  const sendRaw = (message: BrowserClientMessage) => {
    if (socket && socket.readyState === 1 && ready) socket.send(JSON.stringify(message));
  };
  let submittedAddress: string | null = null;
  const navigate = (input: string, engine?: string) => {
    picker.hidden = true;
    submittedAddress = input;
    if (ready) sendRaw({ type: "navigate", input, search_engine: engine });
    else queuedAddress = { input, engine };
  };
  const viewport = () => {
    const rect = view.getBoundingClientRect();
    return {
      width: Math.max(240, Math.floor(rect.width)),
      height: Math.max(200, Math.floor(rect.height)),
      dpr: Math.min(2, Math.max(1, devicePixelRatio || 1)),
    };
  };
  const visible = () => shown && document.visibilityState === "visible";
  const connect = () => {
    if (socket) return;
    clearTimeout(retryTimer);
    const connection = (socket = new WebSocket((location.protocol === "https:" ? "wss:" : "ws:") + "//" + location.host + "/browser"));
    socket.binaryType = "arraybuffer";
    socket.addEventListener("open", () => {
      connection.send(JSON.stringify({ type: "auth", token: molisWorkRequest.token() }));
    });
    socket.addEventListener("message", (event) => {
      if (event.data instanceof ArrayBuffer) {
        pending = event.data;
        if (!drawing) void draw();
        return;
      }
      let message: BrowserServerMessage;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type === "ready") {
        ready = true;
        retry = 0;
        attached = false;
        if (shown) attach();
        else sendRaw({ type: "watch", project_id: projectId });
        return;
      }
      if (message.type === "state") {
        state = message.state;
        render(state);
        follow(state);
        return;
      }
      if (message.type === "choose-search-engine" && message.input === submittedAddress) {
        $("[data-search-choices]").innerHTML =
          message.engines.map((engine) => browserButton("choose-engine", engine.name, "secondary", engine.id)).join("") +
          browserButton("cancel-search", readText("common.control.cancel"), "ghost");
        address.value = message.input;
        picker.hidden = false;
        picker.querySelector("button")?.focus();
        return;
      }
      if (message.type === "copied") {
        copied(message);
        return;
      }
      if (message.type === "error") {
        invalidateCopy();
        fail(new Error(message.message));
      }
    });
    socket.addEventListener("close", () => {
      invalidateCopy();
      socket = null;
      ready = false;
      attached = false;
      if (document.visibilityState === "visible") {
        reconnectPending = false;
        retryTimer = setTimeout(connect, Math.min(15000, 500 * 2 ** retry++));
      } else {
        reconnectPending = true;
      }
    });
  };
  // Listening starts with the workbench; the browser itself starts only when the tab is first shown.
  const attach = () => {
    if (attached || !ready) return;
    attached = true;
    sendRaw({ type: "attach", project_id: projectId, viewport: viewport() });
    sendRaw({ type: "visible", visible: visible() });
    if (queuedAddress) {
      navigate(queuedAddress.input, queuedAddress.engine);
      queuedAddress = null;
    }
  };
  const draw = async () => {
    drawing = true;
    while (pending) {
      const bytes = pending;
      pending = null;
      try {
        const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/jpeg" }));
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
        }
        ctx.drawImage(bitmap, 0, 0);
        bitmap.close?.();
      } catch {
        /* Skip undecodable browser stream frame and await next frame. */
      }
    }
    drawing = false;
  };
  const post = <T>(path: string, body: unknown) =>
    molisWorkRequest<T>("/projects/" + encodeURIComponent(projectId) + "/api/browser/" + path, {
      body: body || {},
      fallback: globalThis.t.text("workbench.side-panel-browser.that-did-not-finish"),
    });
  const fail = (error: unknown, fallback?: string) => showError(error, fallback);
  const current = () => state;
  const { follow, watchReview, decide } = bindBrowserReviews({ routePrefix, approval, tool, visible, current, say, fail });
  root.addEventListener("submit", (event) => {
    event.preventDefault();
    navigate(address.value);
    address.blur();
    focusPage();
  });
  address.addEventListener("input", () => {
    picker.hidden = true;
    submittedAddress = null;
  });
  address.addEventListener("focus", () => address.select());
  address.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state) {
      address.value = state.url || "";
      event.stopPropagation();
      event.preventDefault();
      focusPage();
    }
  });
  root.addEventListener("click", async (event) => {
    // Checked by node type, not instanceof: a node first touched from a same-origin frame carries that frame's prototype.
    const source = event.target as Element | null;
    const target = source?.nodeType === 1 ? source.closest<HTMLElement>("[data-browser-action],[data-browser-download]") : null;
    if (!target) return;
    if (target.matches("[data-browser-download]")) {
      markDownloadSeen(target.dataset.browserDownload!);
      setTimeout(() => {
        if (state) renderSheet(state);
      }, 0);
      return;
    }
    const action = target.dataset.browserAction;
    if (action === "choose-engine" && submittedAddress !== null) {
      navigate(submittedAddress, target.dataset.scope);
      focusPage();
      return;
    }
    if (action === "cancel-search") {
      picker.hidden = true;
      submittedAddress = null;
      address.focus();
      return;
    }
    if (action === "back" || action === "forward") {
      sendRaw({ type: "history", delta: action === "back" ? -1 : 1 });
      return;
    }
    if (action === "reload") {
      sendRaw({ type: "reload" });
      return;
    }
    if (action === "stop") {
      sendRaw({ type: "stop" });
      return;
    }
    if (action === "retry" || action === "restart") {
      sendRaw({ type: "restart" });
      return;
    }
    if (action === "popup-close") {
      sendRaw({ type: "popup-close" });
      return;
    }
    if (action === "dialog-accept" || action === "dialog-cancel") {
      sendRaw({
        type: "dialog",
        id: sheet.dataset.id!,
        accept: action === "dialog-accept",
        prompt_text: sheet.querySelector<HTMLInputElement>("[data-browser-prompt]")?.value,
      });
      focusPage();
      return;
    }
    if (action === "file-cancel") {
      sendRaw({ type: "file-chooser-cancel", id: sheet.dataset.id! });
      focusPage();
      return;
    }
    if (action === "file-pick") {
      if (!state?.file_chooser || state.file_chooser.id !== sheet.dataset.id) return;
      fileChoice = { id: state.file_chooser.id, origin: state.origin, url: state.url };
      fileInput.value = "";
      fileInput.click();
      return;
    }
    if (action === "download-dismiss") {
      markDownloadSeen(sheet.dataset.id!);
      renderSheet(state!);
      return;
    }
    if (action === "give") {
      // What the person sees (their selection, or the page's readable text), with where and when it came from; the
      // Assistant offers it above the bar and the person decides what to ask.
      try {
        const capture = (await post<{ capture: BrowserPageCapture }>("capture", {})).capture;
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
        const text = head + "\n\n" + capture.text;
        window.dispatchEvent(
          new CustomEvent("molis:assistant-message", {
            detail: {
              message_id: crypto.randomUUID(),
              purpose: "suggest",
              source: { surface: "browser", title: globalThis.t.text("workbench.side-panel-browser.side-panel-browser") },
              text: "",
              materials: [{ title, text, url: capture.url }],
            },
          }),
        );
        say(globalThis.t.text("workbench.side-panel-browser.handed-page-assistant-confirm-above-bar-put-input"));
      } catch (error) {
        fail(error);
      }
      return;
    }
    if (action === "takeover" || action === "handback") {
      sendRaw({ type: action });
      document.dispatchEvent(
        new CustomEvent("molis:side-browser-control", {
          detail: { action, project_id: projectId, session_id: state?.control?.work_id || null },
        }),
      );
      if (action === "handback") say(globalThis.t.text("workbench.side-panel-browser.handed-back-assistant-looks-page-again-before-going"));
      return;
    }
    if (action === "approve-once" || action === "reject" || action === "approve-site") {
      await decide(action === "reject" ? "reject" : "approve", action === "approve-site" ? approval.dataset.site : undefined);
      return;
    }
    if (action === "sites") {
      await toggle(target);
      return;
    }
    if (action === "sites-retry") {
      await renderSites();
      return;
    }
    if (action === "site-allow" || action === "site-block" || action === "site-forget") {
      try {
        await setSite(target.dataset.scope!, action === "site-allow" ? "allow" : action === "site-block" ? "block" : "forget");
        await renderSites();
      } catch (error) {
        fail(error);
      }
      return;
    }
  });
  const { renderSites, toggle } = bindSites(sitesBox, current, say, fail);
  fileInput.addEventListener("change", async () => {
    const files = [...(fileInput.files || [])],
      choice = fileChoice;
    fileChoice = null;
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
      if (choice.id !== state?.file_chooser?.id || choice.origin !== state.origin || choice.url !== state.url)
        throw new Error(globalThis.t.text("workbench.side-panel-browser.files-were-not-given-page"));
      await post("upload", { chooser_id: choice.id, files: encoded });
      say(globalThis.t.text("workbench.side-panel-browser.gave-count-file-s-page", { count: files.length }));
    } catch (error) {
      fail(error);
    }
    focusPage();
  });
  const { copied, invalidateCopy, focusPage } = bindPageInput({
    root,
    canvas,
    view,
    cover,
    keys,
    current,
    connected: () => ready && socket?.readyState === 1,
    sendRaw,
    fail,
  });
  // Size and visibility follow the panel.
  let resizeTimer: ReturnType<typeof setTimeout> | undefined;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (ready && view.clientWidth) sendRaw({ type: "resize", viewport: viewport() });
      if (state) renderControl(state);
    }, 120);
  }).observe(view);
  const syncVisible = () => {
    if (document.visibilityState === "visible" && reconnectPending && !socket) {
      reconnectPending = false;
      connect();
    } else if (document.visibilityState !== "visible" && retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
      reconnectPending = true;
    }
    sendRaw({ type: "visible", visible: visible() });
    watchReview();
  };
  document.addEventListener("visibilitychange", syncVisible);
  connect();
  document.addEventListener("molis:side-shown", (event) => {
    const { detail } = event as SideShown<{ url?: string }>;
    if (detail?.tab !== "browser") return;
    const now = detail.open !== false,
      came = now && !shown;
    shown = now;
    if (came) {
      connect();
      attach();
    }
    if (now && detail?.target?.url) {
      navigate(detail.target.url);
    }
    syncVisible();
  });
}

mountBrowser();
