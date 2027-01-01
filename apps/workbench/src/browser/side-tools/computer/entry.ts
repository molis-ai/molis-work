import { escapeHtml as esc, icon, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiRequestCall, UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";
import type {
  ComputerClientMessage,
  ComputerPermission,
  ComputerServerMessage,
  ComputerState,
} from "@molis-ai/molis-work-contracts/services/computer";
import { aiName, controlTransfer, createSideToolSocket, type SideShown } from "../reviews.js";
import { bindComputerReviews } from "./reviews.js";

type Control = "stop" | "takeover" | "handback" | "shelf";

const BRIEFLY_MS = 8_000;

/** One computer per Home: its routes are the Home's, whichever project the panel stands in. */
const COMPUTER = "/api/computer";

interface ComputerRecord {
  started_at: string;
  goal?: string;
  outcome: string;
  steps: { summary: string; app?: { name: string } | null }[];
}
interface ShelfHost {
  request: UiRequestCall;
  say(text: string): void;
  sayError(error: unknown, fallback: string): void;
  readText: UiTextTool["text"];
  state: { record_id?: string | null } | null;
  current?: () => boolean;
}

// Put the current round's record on the Shelf (specs/computer-use §5): the goal, the result and a short step summary as text,
// in the person's words; the Host adds the latest screenshot and reaches Shelf through its public actions (PG-057).
export async function putComputerRecordOnShelf(env: ShelfHost) {
  const id = env.state?.record_id;
  if (!id) return;
  let receiving = false;
  try {
    const result = await env.request<{ record: ComputerRecord | null }>(
      COMPUTER + "/records/" + encodeURIComponent(id),
    );
    if (env.current && !env.current()) return;
    const record = result.record;
    if (!record) throw new Error(env.readText("workbench.side-panel-computer.could-not-add-shelf"));
    const outcome =
      record.outcome === "completed"
        ? env.readText("common.control.done")
        : record.outcome === "failed"
          ? env.readText("workbench.side-panel-computer.failed")
          : record.outcome === "stopped"
            ? env.readText("workbench.side-panel-computer.stopped")
            : record.outcome === "yielded"
            ? env.readText("workbench.side-panel-computer.gave-way")
            : env.readText("workbench.side-panel-computer.progress");
    const lines = [
      record.goal ? env.readText("workbench.side-panel-computer.goal-goal", { goal: record.goal }) : "",
      env.readText("workbench.side-panel-computer.result-outcome", { outcome }),
      "",
      env.readText("workbench.side-panel-computer.steps-n", { n: record.steps.length }),
      ...record.steps
        .slice(-40)
        .map(
          (step) =>
            "- " +
            (step.app ? env.readText("workbench.side-panel-computer.app-quote", { name: step.app.name }) : "") +
            step.summary,
        ),
    ].filter(Boolean);
    const startedAt = new Date(record.started_at);
    const startedText = Number.isNaN(startedAt.getTime())
      ? String(record.started_at)
      : globalThis.format && typeof globalThis.format.date === "function"
        ? globalThis.format.date(startedAt.toISOString(), "datetime")
        : startedAt.toISOString().slice(0, 16).replace("T", " ");
    const title =
      env.readText("workbench.side-panel-computer.computer-operation") +
      env.readText("common.punctuation.in-parens", { value: startedText });
    receiving = true;
    await env.request(COMPUTER + "/records/" + encodeURIComponent(id) + "/receive", {
      body: { title, text: lines.join("\n") },
      fallback: env.readText("workbench.side-panel-computer.could-not-add-shelf"),
    });
    env.say(env.readText("workbench.side-panel-computer.added-shelf"));
  } catch (error) {
    env.sayError(error, receiving ? env.readText("workbench.side-panel-computer.could-not-add-shelf") : env.readText("workbench.side-panel-computer.record-read-failed"));
  }
}

interface ComputerElements {
  view: HTMLElement;
  canvas: HTMLCanvasElement;
  marker: HTMLElement;
  strip: HTMLElement;
  appEl: HTMLElement;
  title: HTMLElement;
  activityEl: HTMLElement;
  controls: NodeListOf<HTMLButtonElement>;
  statusBox: HTMLElement;
  queue: HTMLElement;
}

/** The rounds that wait for the computer, the next one first. A row stays the same node while its round waits, so a press or the focus on it is not lost. */
function renderQueue(box: HTMLElement, waiting: ComputerState["queue"]): void {
  box.hidden = !waiting.length;
  if (box.hidden) return;
  const list = box.querySelector("ol")!;
  const rows = new Map([...list.children].map((row) => [(row as HTMLElement).dataset.computerWaiting, row]));
  waiting.forEach((one, at) => {
    let row = rows.get(one.id);
    rows.delete(one.id);
    if (!row) {
      row = document.createElement("li");
      (row as HTMLElement).dataset.computerWaiting = one.id;
      const skip = globalThis.t.text("workbench.side-panel-computer.not-needed");
      row.innerHTML = `<span class="side-control__mark" aria-hidden="true">${icon("sparkles")}</span><span class="side-control__said"><b></b><small></small></span>` +
        renderButton({ label: globalThis.t.text("workbench.side-panel-computer.go-first"), size: "sm", variant: "secondary", attrs: { "data-computer-wait": "first" } }) +
        renderButton({ label: skip, size: "sm", variant: "ghost", icon: "x", iconOnly: true, attrs: { "data-computer-wait": "skip", title: skip } });
    }
    const title = one.title || globalThis.t.text("workbench.side-panel-browser.unnamed-conversation");
    row.querySelector("b")!.textContent = title;
    row.querySelector("small")!.textContent = globalThis.t.text("workbench.side-panel-computer.needs-computer", { who: aiName(one.plugin_id) });
    for (const button of row.querySelectorAll<HTMLElement>("[data-computer-wait]")) button.setAttribute("aria-label", `${button.textContent} · ${title}`);
    if (list.children[at] !== row) list.insertBefore(row, list.children[at] ?? null);
  });
  for (const gone of rows.values()) gone.remove();
}

function renderComputerStatus(statusBox: HTMLElement, state: ComputerState, projectId: string): void {
  const problem = state.helper?.problem,
    perms = state.permissions;
  const missing = perms ? (Object.keys(perms) as ComputerPermission[]).filter((k) => !perms[k]) : [];
  let statusHtml = "",
    failureWords: string | undefined;
  const box = (titleText: string, words: string) => "<h3>" + esc(titleText) + "</h3><p>" + esc(words) + "</p>";
  if (!state.enabled) {
    statusHtml =
      box(
        globalThis.t.text("workbench.side-panel-computer.assistants-use-computer-off"),
        globalThis.t.text("workbench.side-panel-computer.needs-system-permissions-affects-whole-computer-so-off"),
      );
  } else if (state.helper?.state === "unsupported") {
    failureWords = globalThis.t.text("workbench.side-panel-computer.using-computer-needs-mac-os-14-later");
    statusHtml = box(globalThis.t.text("workbench.side-panel-computer.unavailable"), failureWords);
  } else if (state.helper?.state === "missing") {
    failureWords = globalThis.t.text("workbench.side-panel-computer.install-has-no-computer-helper");
    statusHtml = box(globalThis.t.text("workbench.side-panel-computer.computer-helper-missing"), failureWords);
  } else if (perms && missing.length) {
    const names = {
      accessibility: globalThis.t.text("workbench.side-panel-computer.accessibility"),
      screen_recording: globalThis.t.text("workbench.side-panel-computer.screen-recording"),
      input_monitoring: globalThis.t.text("workbench.side-panel-computer.input-monitoring"),
    };
    statusHtml =
      box(
        globalThis.t.text("workbench.side-panel-computer.system-permissions-needed"),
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
    failureWords = globalThis.t.text("common.request-client.can-t-do-that-right-now-try-again");
    statusHtml = box(
      globalThis.t.text("workbench.side-panel-computer.computer-helper-unavailable-right-now"),
      failureWords,
    );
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
  const idle = !state.control || state.control.mode === "idle";
  if (idle && (!state.enabled || !statusHtml)) {
    const qs = new URLSearchParams();
    if (projectId) qs.set("project", projectId);
    const settingsHref = "/settings/assistant" + (qs.size ? "?" + qs.toString() : "") + "#assistant-computer-title";
    if (state.enabled) statusHtml = box(
      globalThis.t.text("workbench.side-panel-computer.assistant-has-not-started-using-computer-yet"),
      globalThis.t.text("workbench.side-panel-computer.live-view"),
    );
    statusHtml += '<p><a class="mw-btn mw-btn--secondary mw-btn--sm" href="' + esc(settingsHref) + '">' +
      esc(globalThis.t.text("workbench.side-panel-computer.open-assistant-settings")) + "</a></p>";
  }
  statusBox.toggleAttribute("data-setup", idle && !!statusHtml);
  if (idle && statusHtml) {
    statusHtml += '<p class="side-computer-policy">' +
      esc(globalThis.t.text("workbench.side-panel-computer.confirmation-policy")) + "</p>";
  }
  if (statusBox.innerHTML !== statusHtml) statusBox.innerHTML = statusHtml;
  if (failureWords && problem) molisWorkRequest.show(statusBox.querySelector("p")!, problem, failureWords);
  statusBox.hidden = !statusHtml;
}

/** Who has the computer and what they are at. While it is the person's, what happens once they give it back. */
export function controlWords(state: ComputerState): { title: string; sub: string } {
  const { mode, activity, paused_reason, plugin_id, session_id, awaited } = state.control, app = state.target?.name ?? activity?.app;
  if (mode !== "assistant") return {
    title: mode === "paused" && paused_reason === "person" ? globalThis.t.text("workbench.side-panel-computer.stopped") : globalThis.t.text("workbench.side-panel-browser.you-have-it"),
    sub: session_id && paused_reason === "person-input" ? globalThis.t.text("workbench.side-panel-computer.stopped-for-you")
      : awaited ? globalThis.t.text("workbench.side-panel-browser.looks-again-after") : globalThis.t.text("workbench.side-panel-computer.left-alone-until"),
  };
  const who = aiName(plugin_id), repeats = activity?.unchanged_repeats || 0;
  return {
    title: app ? globalThis.t.text("workbench.side-panel-computer.uses-app", { who, app }) : globalThis.t.text("workbench.side-panel-computer.uses-computer", { who }),
    sub: repeats > 1 ? globalThis.t.text("workbench.side-panel-computer.unchanged-repeats", { count: repeats }) : activity?.summary ?? "",
  };
}

/** Where on the picture AI is at, once there is one. */
function placeMarker(els: ComputerElements, state: ComputerState): void {
  const point = state.control?.mode === "assistant" ? state.control.activity?.point : null;
  els.marker.hidden = !point || els.view.dataset.drawn === undefined;
  if (!point || els.marker.hidden) return;
  const { offsetLeft, offsetTop, offsetWidth, offsetHeight, width, height } = els.canvas;
  els.marker.style.left = offsetLeft + (point.x / width) * offsetWidth + "px";
  els.marker.style.top = offsetTop + (point.y / height) * offsetHeight + "px";
}

function renderComputerPanel(els: ComputerElements, state: ComputerState, projectId: string): void {
  renderComputerStatus(els.statusBox, state, projectId);
  renderQueue(els.queue, state.queue ?? []);
  const mode = state.control?.mode || "idle", acting = mode !== "idle";
  // A pause outlasts the round it stopped: then there is nothing to see or stop, only to hand back.
  const round = (acting && state.control.session_id) || "";
  els.strip.hidden = !acting;
  els.view.hidden = !round;
  const show = { stop: Boolean(round), takeover: mode === "assistant", handback: acting && mode !== "assistant", shelf: Boolean(state.record_id) };
  els.controls.forEach((button) => { button.hidden = !show[button.dataset.computerAction as Control]; });
  // What another round, or nobody, was shown is not what this one sees.
  if (els.view.dataset.computerRound !== round) { els.view.dataset.computerRound = round; delete els.view.dataset.drawn; }
  placeMarker(els, state);
  if (!acting) return;
  const { title, sub } = controlWords(state);
  els.strip.dataset.mode = mode === "assistant" ? "assistant" : "you";
  els.appEl.textContent = state.target?.name ?? "";
  els.title.textContent = els.title.title = title;
  els.activityEl.textContent = els.activityEl.title = sub;
  els.activityEl.toggleAttribute("data-repeating", mode === "assistant" && (state.control.activity?.unchanged_repeats || 0) > 1);
}

function createComputerSocket(opts: {
  els: ComputerElements;
  visible: () => boolean;
  onState: (state: ComputerState) => void;
  onPicture: () => void;
  sayError: (error: unknown) => void;
}) {
  const { els, visible, onState, onPicture, sayError } = opts;
  const ctx = els.canvas.getContext("2d")!;
  let pending: ArrayBuffer | null = null,
    drawing = false;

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
      els.canvas.width = bmp.width;
      els.canvas.height = bmp.height;
      ctx.drawImage(bmp, 0, 0);
      bmp.close?.();
      els.view.dataset.drawn = "";
      onPicture();
    } catch {
      /* a dropped frame is fine; the next one redraws */
    }
    void draw();
  };
  const transfer = controlTransfer(
    () => [...els.controls].filter(key => ["takeover", "handback"].includes(key.dataset.computerAction!)),
    () => els.activityEl, () => transport.reconnect(),
  );
  let last: ComputerState | null = null;
  const transport = createSideToolSocket<ComputerClientMessage, ComputerServerMessage>({
    path: "/computer",
    token: () => document.querySelector<HTMLMetaElement>('meta[name="molis-work-page-session"]')?.content || "",
    onBinary: (data) => {
      pending = data;
      if (!drawing) void draw();
    },
    onReady: () => {
      transport.sendRaw({ type: "watch" });
      transport.sendRaw({ type: "visible", visible: visible() });
    },
    onMessage: (message) => {
      if (message.type === "state") {
        last = message.state;
        onState(last);
        transfer.state(last.control?.mode ?? "idle");
      } else if (message.type === "error") {
        if (last) onState(last);
        transfer.rejected();
        sayError(message);
      }
    },
    onClose() { last = null; transfer.lost(); },
  });
  const syncVisibility = () => {
    transport.syncVisibility();
    transport.sendRaw({ type: "visible", visible: visible() });
  };
  return { press: (action: "takeover" | "handback") => transfer.press(action, () => transport.sendRaw({ type: action })),
    connect: transport.connect, syncVisibility };
}

export function mountComputer() {
  const root = document.querySelector<HTMLElement>("[data-computer]");
  if (!root) return;
  const readText = globalThis.t.text;
  /** The block it stands in: its header has a key of this panel's too. */
  const block = root.closest<HTMLElement>("[data-side-block]") ?? root;
  const $ = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const els: ComputerElements = {
    view: $("[data-computer-view]"),
    canvas: $<HTMLCanvasElement>("[data-computer-canvas]"),
    marker: $("[data-computer-marker]"),
    strip: $("[data-computer-strip]"),
    appEl: $("[data-computer-app]"),
    title: $("[data-computer-title]"),
    activityEl: $("[data-computer-activity]"),
    controls: block.querySelectorAll<HTMLButtonElement>("[data-computer-action]"),
    statusBox: $("[data-computer-status]"),
    queue: $("[data-computer-queue]"),
  };
  const live = $("[data-computer-live]"),
    approval = $("[data-computer-approval]");
  const projectId = document.body.dataset.projectId || "";
  const routePrefix =
    document.body.dataset.routePrefix || (projectId ? "/projects/" + encodeURIComponent(projectId) : "");
  let state: ComputerState | null = null,
    shown = false;
  let passing: ReturnType<typeof setTimeout> | undefined;
  const say = (text: string) => {
    clearTimeout(passing);
    if (live) live.textContent = text || "";
  };
  /** What a press came to, for as long as it takes to read: how things stand is in the panel itself. */
  const sayBriefly = (text: string) => {
    say(text);
    passing = setTimeout(() => say(""), BRIEFLY_MS);
  };
  const sayError = (error: unknown, fallback?: string) => {
    clearTimeout(passing);
    if (live)
      molisWorkRequest.show(
        live,
        error,
        fallback ?? readText("workbench.side-panel-computer.computer-helper-unavailable-right-now"),
      );
  };
  const visible = () => shown && document.visibilityState === "visible";
  const { follow, decide } = bindComputerReviews({ state: () => state, visible, sayError, routePrefix, approval });
  const adding = new Set<string>();
  const shelf = block.querySelector<HTMLButtonElement>('[data-computer-action="shelf"]')!;
  const paintShelf = () => {
    if (!shelf) return;
    shelf.disabled = !!state?.record_id && adding.has(state.record_id);
    shelf.ariaBusy = shelf.disabled ? "true" : null;
  };
  const ws = createComputerSocket({
    els,
    visible,
    sayError,
    onPicture: () => { if (state) placeMarker(els, state); },
    onState: (next) => {
      state = next;
      renderComputerPanel(els, state, projectId);
      paintShelf();
      follow();
    },
  });

  const control = async (action: Control) => {
    if (action === "stop") {
      await molisWorkRequest(COMPUTER + "/control", { body: { action: "stop" } }).catch(sayError);
      return;
    }
    if (action === "shelf") {
      const id = state?.record_id;
      if (!id || adding.has(id)) return;
      adding.add(id); paintShelf();
      say(readText("workbench.side-panel-computer.adding-shelf"));
      try {
        await putComputerRecordOnShelf({ request: molisWorkRequest, say: sayBriefly, sayError, readText, state,
          current: () => {
            if (state?.record_id === id) return true;
            sayBriefly(readText("workbench.side-panel-computer.record-changed"));
            return false;
          } });
      } finally { adding.delete(id); paintShelf(); }
      return;
    }
    if (!ws.press(action)) sayBriefly(readText("workbench.side-panel-browser.not-connected"));
  };
  block.addEventListener("click", (event) => {
    const target = event.target as Element;
    const review = target.closest<HTMLElement>("[data-computer-review]");
    if (review) {
      if (!event.isTrusted) return;
      if (review.dataset.computerReview === "approve-once") void decide("approve", { lifespan: "once" });
      else if (review.dataset.computerReview === "approve-permanent") void decide("approve", { remember: "permanent" });
      else void decide("reject");
      return;
    }
    const queued = target.closest<HTMLElement>("[data-computer-wait]"), waiting = queued?.closest<HTMLElement>("[data-computer-waiting]")?.dataset.computerWaiting;
    if (queued && waiting) {
      const first = queued.dataset.computerWait === "first", held = ["paused", "taken-over"].includes(state?.control?.mode ?? "");
      void molisWorkRequest(COMPUTER + "/control", { body: { action: first ? "first" : "skip", waiting } })
        .then(() => sayBriefly(first ? held ? readText("workbench.side-panel-computer.goes-first-after-you") : readText("workbench.side-panel-computer.goes-now") : readText("workbench.side-panel-computer.goes-on-without")))
        .catch(sayError);
      return;
    }
    const act = target.closest<HTMLElement>("[data-computer-action]");
    if (act) {
      void control(act.dataset.computerAction as Control);
      return;
    }
    const grant = target.closest<HTMLElement>("[data-computer-grant]");
    if (grant) {
      void molisWorkRequest(COMPUTER + "/permissions", { body: { kind: grant.dataset.computerGrant } })
        .then(() =>
          say(globalThis.t.text("workbench.side-panel-computer.opened-system-settings-grant-there-come-back-here")),
        )
        .catch(sayError);
    }
  });
  document.addEventListener("visibilitychange", ws.syncVisibility);
  ws.connect();
  document.addEventListener("molis:side-shown", (event) => {
    const { detail } = event as SideShown;
    if (detail?.tab !== "computer") return;
    const now = detail.open !== false,
      came = now && !shown;
    shown = now;
    if (came) ws.connect();
    ws.syncVisibility();
  });
}
