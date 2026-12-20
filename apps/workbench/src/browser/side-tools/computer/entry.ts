import { escapeHtml as esc, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {
  ComputerActivity,
  ComputerClientMessage,
  ComputerPermission,
  ComputerServerMessage,
  ComputerState,
} from "@molis-ai/molis-work-contracts/services/computer";
import type { SideShown } from "../events.js";
import { bindComputerReviews } from "./reviews.js";
import { putComputerRecordOnShelf } from "./shelf.js";

type Control = "pause" | "stop" | "takeover" | "handback" | "shelf";

function mountComputer() {
  const root = document.querySelector<HTMLElement>("[data-computer]");
  if (!root) return;
  const readText = globalThis.t.text;
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const view = $("[data-computer-view]"),
    canvas = $<HTMLCanvasElement>("[data-computer-canvas]"),
    cover = $("[data-computer-cover]"),
    marker = $("[data-computer-marker]");
  const strip = $("[data-computer-strip]"),
    appEl = $("[data-computer-app]"),
    activityEl = $("[data-computer-activity]"),
    controls = root.querySelectorAll<HTMLButtonElement>("[data-computer-action]");
  const statusBox = $("[data-computer-status]"),
    live = $("[data-computer-live]"),
    approval = $("[data-computer-approval]");
  const ctx = canvas.getContext("2d")!;
  const projectId = document.body.dataset.projectId || "";
  const routePrefix = document.body.dataset.routePrefix || (projectId ? "/projects/" + encodeURIComponent(projectId) : "");
  let socket: WebSocket | null = null,
    ready = false,
    state: ComputerState | null = null;
  let shown = false,
    retry = 0,
    reconnectPending = false,
    retryTimer: ReturnType<typeof setTimeout> | undefined;
  let pending: ArrayBuffer | null = null,
    drawing = false;
  const say = (text: string) => {
    if (live) live.textContent = text || "";
  };
  const sayError = (error: unknown) => {
    if (live) molisWorkRequest.show(live, error, readText("workbench.side-panel-computer.computer-helper-unavailable-right-now"));
  };
  const sendRaw = (message: ComputerClientMessage) => {
    if (socket && socket.readyState === 1 && ready) socket.send(JSON.stringify(message));
  };
  const visible = () => shown && document.visibilityState === "visible";
  const connect = () => {
    if (socket) return;
    clearTimeout(retryTimer);
    const connection = (socket = new WebSocket((location.protocol === "https:" ? "wss:" : "ws:") + "//" + location.host + "/computer"));
    socket.binaryType = "arraybuffer";
    socket.addEventListener("open", () =>
      connection.send(
        JSON.stringify({
          type: "auth",
          token: document.querySelector<HTMLMetaElement>('meta[name="molis-work-page-session"]')?.content || "",
        }),
      ),
    );
    socket.addEventListener("message", (event) => {
      if (event.data instanceof ArrayBuffer) {
        pending = event.data;
        if (!drawing) void draw();
        return;
      }
      let message: ComputerServerMessage;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.type === "ready") {
        ready = true;
        retry = 0;
        sendRaw({ type: "watch" });
        sendRaw({ type: "visible", visible: visible() });
        return;
      }
      if (message.type === "state") {
        state = message.state;
        render();
        follow();
        return;
      }
      if (message.type === "error") sayError(message);
    });
    socket.addEventListener("close", () => {
      socket = null;
      ready = false;
      if (document.visibilityState === "visible") {
        reconnectPending = false;
        retryTimer = setTimeout(connect, Math.min(15000, 500 * 2 ** retry++));
      } else {
        reconnectPending = true;
      }
    });
  };
  const draw = async () => {
    if (!pending) {
      drawing = false;
      return;
    }
    drawing = true;
    const data = pending;
    pending = null;
    try {
      const bmp = await createImageBitmap(new Blob([data], { type: "image/png" }));
      canvas.width = bmp.width;
      canvas.height = bmp.height;
      ctx.drawImage(bmp, 0, 0);
      bmp.close?.();
      cover.hidden = true;
    } catch {
      /* a dropped frame is fine; the next one redraws */
    }
    void draw();
  };
  const placeMarker = (point: ComputerActivity["point"] | undefined) => {
    if (!point || !canvas.width) {
      marker.hidden = true;
      return;
    }
    const rect = canvas.getBoundingClientRect(),
      vrect = view.getBoundingClientRect();
    marker.style.left = rect.left - vrect.left + (point.x / canvas.width) * rect.width + "px";
    marker.style.top = rect.top - vrect.top + (point.y / canvas.height) * rect.height + "px";
    marker.hidden = false;
  };
  const render = () => {
    if (!state) return;
    const mode = state.control?.mode || "idle";
    // The status panel: off, unsupported, missing permissions, or nothing in the way.
    const problem = state.helper?.problem,
      perms = state.permissions,
      missing = perms ? (Object.keys(perms) as ComputerPermission[]).filter((k) => !perms[k]) : [];
    let statusHtml = "";
    const box = (h: string, p: string) => "<h3>" + esc(globalThis.t.text(h)) + "</h3><p>" + esc(p) + "</p>";
    let failureWords: string | undefined;
    const problemBox = (title: string, words: string) => {
      failureWords = words;
      return box(title, words);
    };
    if (!state.enabled) {
      const qs = new URLSearchParams();
      if (projectId) qs.set("project", projectId);
      const settingsHref = "/settings/assistant" + (qs.size ? "?" + qs.toString() : "") + "#assistant-computer-title";
      statusHtml =
        box(
          "workbench.side-panel-computer.assistants-use-computer-off",
          globalThis.t.text("workbench.side-panel-computer.needs-system-permissions-affects-whole-computer-so-off"),
        ) +
        '<p><a class="mw-btn mw-btn--secondary mw-btn--sm" href="' +
        esc(settingsHref) +
        '">' +
        esc(globalThis.t.text("workbench.side-panel-computer.open-assistant-settings")) +
        "</a></p>";
    } else if (state.helper?.state === "unsupported") {
      statusHtml = problemBox(
        "workbench.side-panel-computer.unavailable",
        globalThis.t.text("workbench.side-panel-computer.using-computer-needs-mac-os-14-later"),
      );
    } else if (state.helper?.state === "missing") {
      statusHtml = problemBox(
        "workbench.side-panel-computer.computer-helper-missing",
        globalThis.t.text("workbench.side-panel-computer.install-has-no-computer-helper"),
      );
    } else if (perms && missing.length) {
      const names = {
        accessibility: globalThis.t.text("workbench.side-panel-computer.accessibility"),
        screen_recording: globalThis.t.text("workbench.side-panel-computer.screen-recording"),
        input_monitoring: globalThis.t.text("workbench.side-panel-computer.input-monitoring"),
      };
      statusHtml =
        box(
          "workbench.side-panel-computer.system-permissions-needed",
          globalThis.t.text("workbench.side-panel-computer.system-settings-privacy-security-turn-these-molis-work"),
        ) +
        missing
          .map(
            (k, index) =>
              '<div class="side-computer-perm"><span>' +
              esc(names[k] || k) +
              "</span>" +
              renderButton({
                label: globalThis.t.text("workbench.side-panel-computer.grant"),
                variant: index === 0 ? "primary" : "secondary",
                attrs: { "data-computer-grant": k },
              }) +
              "</div>",
          )
          .join("");
    } else if (problem) {
      statusHtml = problemBox("workbench.side-panel-computer.computer-helper-unavailable-right-now", readText("common.request-client.can-t-do-that-right-now-try-again"));
    } else if (state.presence?.locked || state.presence?.away) {
      statusHtml =
        "<p>" +
        esc(
          state.presence.reason
            ? globalThis.t.text("workbench.side-panel-computer.reason-assistant-not-using-computer-right-now", {
                reason: state.presence.reason,
              })
            : globalThis.t.text("workbench.side-panel-computer.assistant-not-using-computer-right-now"),
        ) +
        "</p>";
    }
    statusBox.innerHTML = statusHtml;
    if (failureWords && problem) molisWorkRequest.show(statusBox.querySelector("p")!, problem, failureWords);
    statusBox.hidden = !statusHtml;
    // The doing strip and controls.
    const acting = mode === "assistant" || mode === "paused" || mode === "taken-over";
    strip.hidden = !acting;
    if (acting) {
      appEl.textContent = state.target
        ? globalThis.t.text("workbench.side-panel-computer.app-quote", { name: state.target.name })
        : state.control?.activity?.app || "";
      const paused =
        mode === "paused"
          ? globalThis.t.text("workbench.side-panel-computer.paused-why", {
              why:
                state.control?.paused_reason === "person-input"
                  ? globalThis.t.text("workbench.side-panel-computer.moved-mouse-keyboard")
                  : globalThis.t.text("workbench.side-panel-computer.paused"),
            })
          : mode === "taken-over"
            ? globalThis.t.text("workbench.side-panel-computer.have-taken-over")
            : "";
      const repeats = state.control?.activity?.unchanged_repeats || 0;
      activityEl.toggleAttribute("data-repeating", !paused && repeats > 1);
      activityEl.textContent =
        paused ||
        (repeats > 1 ? globalThis.t.text("workbench.side-panel-computer.unchanged-repeats", { count: repeats }) : "") ||
        state.control?.activity?.summary ||
        globalThis.t.text("workbench.side-panel-computer.using-computer");
      placeMarker(mode === "assistant" ? state.control?.activity?.point : null);
    } else marker.hidden = true;
    const show = {
      pause: mode === "assistant",
      handback: mode === "paused" || mode === "taken-over",
      takeover: mode === "assistant" || mode === "paused",
      shelf: !!state.record_id,
      stop: acting,
    };
    controls.forEach((btn) => (btn.hidden = !show[btn.dataset.computerAction as Control]));
    cover.hidden = canvas.width > 0 && acting;
  };
  const { follow, decide } = bindComputerReviews({ state: () => state, visible, sayError, routePrefix, approval });
  const control = async (action: Control) => {
    if (action === "stop") {
      const work = state?.control?.work_id;
      sendRaw({ type: "stop" });
      if (work)
        await molisWorkRequest(routePrefix + "/api/assistant/works/" + encodeURIComponent(work) + "/control", {
          body: { kind: "stop" },
        }).catch(sayError);
      return;
    }
    if (action === "shelf") {
      await putOnShelf();
      return;
    }
    sendRaw({ type: action });
  };
  const putOnShelf = () => putComputerRecordOnShelf({ request: molisWorkRequest, routePrefix, say, sayError, readText, state });
  root.addEventListener("click", (event) => {
    const target = event.target as Element;
    const review = target.closest<HTMLElement>("[data-computer-review]");
    if (review) {
      if (review.dataset.computerReview === "approve") void decide("approve", { lifespan: "once" });
      else if (review.dataset.computerReview === "approve-permanent") void decide("approve", { remember: "permanent" });
      else void decide("reject");
      return;
    }
    const act = target.closest<HTMLElement>("[data-computer-action]");
    if (act) {
      void control(act.dataset.computerAction as Control);
      return;
    }
    const grant = target.closest<HTMLElement>("[data-computer-grant]");
    if (grant) {
      void molisWorkRequest(routePrefix + "/api/computer/permissions", { body: { kind: grant.dataset.computerGrant } })
        .then(() => say(globalThis.t.text("workbench.side-panel-computer.opened-system-settings-grant-there-come-back-here")))
        .catch(sayError);
      return;
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && reconnectPending && !socket) {
      reconnectPending = false;
      connect();
    } else if (document.visibilityState !== "visible" && retryTimer !== undefined) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
      reconnectPending = true;
    }
    sendRaw({ type: "visible", visible: visible() });
  });
  connect();
  document.addEventListener("molis:side-shown", (event) => {
    const { detail } = event as SideShown;
    if (detail?.tab !== "computer") return;
    const now = detail.open !== false,
      came = now && !shown;
    shown = now;
    if (came) {
      connect();
    }
    sendRaw({ type: "visible", visible: visible() });
  });
}

mountComputer();
