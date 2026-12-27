import { icon, type PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import { runBusy } from "../browser-utils.js";
import type { LinkHost } from "../shell/link-kit.js";
import { mountBoard, type BoardState } from "./board.js";
import { projectBoardCopy } from "./project-copy.js";
import { sheet } from "./styles.js";

const t = globalThis.t;
const node = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "", className = "") => {
  const result = document.createElement(tag);
  result.className = className;
  result.textContent = text;
  return result;
};
function button(label: string, run: () => void, variant = "ghost") {
  const action = node("button", label, "mw-btn mw-btn--" + variant);
  action.type = "button";
  action.addEventListener("click", run);
  return action;
}

function dialog(title: string, close: () => void) {
  const box = node("dialog", "", "mw-link-dialog");
  const label = node("h2", title);
  const header = node("header");
  const dismiss = button(t.text("common.control.close"), close);
  const content = node("section");
  const status = node("p", "", "mw-link-status");
  status.role = "status";
  box.ariaLabel = title;
  box.addEventListener("cancel", event => { event.preventDefault(); close(); });
  header.append(label, dismiss);
  box.append(header, content, status);
  document.body.append(box);
  box.showModal();
  return { box, content, header, label, dismiss, status };
}

const style = node("style", sheet);
let active: HTMLDialogElement | undefined;
function open(host: LinkHost) {
  if (active?.isConnected) {
    if (!active.open) active.showModal();
    return;
  }
  if (!style.isConnected) document.head.append(style);
  const life = new AbortController(), { signal } = life;
  let state: BoardState | undefined, sub: HTMLDialogElement | undefined, busy = false;
  const destroy = () => {
    life.abort();
    sub?.remove();
    box.close();
    box.remove();
    active = undefined;
  };
  const endPrompt = () => {
    if (busy) return;
    sub?.close();
    sub?.remove();
    sub = undefined;
  };
  const close = () => {
    if (state?.saving || busy || sub) return;
    if (!state?.dirty) return destroy();
    const prompt = dialog(t.text("workbench.link.unsaved"), endPrompt);
    sub = prompt.box;
    const actions = node("footer");
    actions.append(button(t.text("workbench.link.continue"), endPrompt), button(t.text("workbench.link.discard"), destroy, "danger"));
    prompt.content.append(node("p", t.text("workbench.link.keep-editing")), actions);
  };
  const { box, content, label, header, dismiss, status } = dialog(t.text("workbench.link.tools"), close);
  active = box;
  const unbind = globalThis.molisWorkAccountTransition?.page(box, async () => !!state?.dirty || !!state?.saving || busy, destroy, () => {});
  if (unbind) signal.addEventListener("abort", unbind, { once: true });
  window.addEventListener("beforeunload", event => {
    if (!state?.dirty && !state?.saving && !busy) return;
    event.preventDefault();
    event.returnValue = "";
  }, { signal });
  window.addEventListener("pagehide", destroy, { once: true, signal });

  // The preview is owned by Work and freezes the exact selection or saved file until confirmed or dismissed.
  const offer = (text: string, whole = false) => {
    if (sub || !box.open || !state?.ready || state.saving) return false;
    const title = whole ? t.text("workbench.link.board-copy") : t.text("workbench.link.selection");
    const preview = dialog(title, endPrompt);
    sub = preview.box;
    const target = node("p", t.text("workbench.link.destination", { project: host.project.display_name }));
    const actions = node("footer"), cancel = button(t.text("common.control.cancel"), endPrompt);
    const store = button(t.text("workbench.link.keep"), () => {
      if (busy) return;
      busy = cancel.disabled = preview.dismiss.disabled = true;
      void runBusy(store, async () => {
        try {
          const file = new File([whole ? projectBoardCopy(text) : text], whole ? "whiteboard.json" : "whiteboard-selection.txt", { type: whole ? "application/json" : "text/plain" });
          const result = await molisWorkRequest<{ version_uuid: string }>(host.route("/api/artifacts/import/original"), {
            file, headers: { "x-molis-work-filename": encodeURIComponent(file.name) }, signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
          });
          if (!result.version_uuid || signal.aborted) throw new Error("Missing artifact receipt");
          busy = false;
          endPrompt();
          status.textContent = t.text("workbench.link.saved", { project: host.project.display_name });
        } catch (error) {
          preview.status.textContent = molisWorkRequest.text(error) + " " + t.text("workbench.link.verify");
        } finally { busy = cancel.disabled = preview.dismiss.disabled = false; }
      });
    }, whole ? "primary" : "secondary");
    actions.append(cancel, store);
    if (whole) {
      preview.content.append(node("p", t.text("workbench.link.includes")));
    } else {
      const quote = node("blockquote", text);
      quote.tabIndex = 0;
      preview.content.append(quote, node("p", t.text("workbench.link.private")));
      const assistant = button(t.text("workbench.link.assistant"), () => {
        if (busy) return;
        const accepted = !document.dispatchEvent(new CustomEvent("molis:assistant-open", { cancelable: true, detail: {
          ask: true, personalDraft: true, source: { surface: "whiteboard", title }, materials: [{ kind: "text", title, text }],
        } }));
        if (!accepted) { preview.status.textContent = t.text("workbench.link.ask-failed"); return; }
        endPrompt();
        // Keep the live frame, including edits that have yet to be saved, while the person writes their message.
        box.close();
        window.molisToast?.(t.text("workbench.link.return"));
      }, "primary");
      actions.append(assistant);
    }
    preview.content.append(target, actions);
    return true;
  };

  const board = async () => {
    const frame = node("iframe");
    const title = t.text("workbench.link.whiteboard");
    label.textContent = box.ariaLabel = frame.title = title;
    frame.referrerPolicy = "no-referrer";
    frame.ariaBusy = "true";
    frame.sandbox.add("allow-scripts", "allow-downloads");
    const copy = button(t.text("workbench.link.board-copy"), () => {
      if (state?.saved && !state.dirty) offer(state.saved, true);
    }, "secondary");
    copy.hidden = true;
    header.insertBefore(copy, dismiss);
    const task = new AbortController();
    signal.addEventListener("abort", () => task.abort(), { once: true });
    const failed = (message: string, original?: string | null) => {
      if (task.signal.aborted) return;
      task.abort();
      state = undefined;
      copy.remove();
      box.classList.remove("mw-link-board");
      content.replaceChildren(node("p", message));
      status.textContent = "";
      if (original) {
        const file = URL.createObjectURL(new Blob([original], { type: "application/json" }));
        const download = node("a", t.text("workbench.link.download"), "mw-btn mw-btn--secondary");
        download.href = file;
        download.download = "whiteboard.json";
        signal.addEventListener("abort", () => URL.revokeObjectURL(file), { once: true });
        content.append(download);
      }
      content.append(button(t.text("common.control.retry"), () => void board()));
    };
    status.textContent = t.text("workbench.link.loading");
    box.classList.add("mw-link-board");
    // Append only after src is assigned, so an about:blank load cannot take the port.
    const holder = node("div");
    holder.className = "mw-link-canvas";
    content.replaceChildren(holder);
    try {
      await mountBoard(frame, host.project.project_id, task.signal, {
        mount() { holder.append(frame); },
        selection: text => offer(text),
        failed,
        paint(next, problem) {
          state = next;
          frame.ariaBusy = String(!next.ready);
          dismiss.disabled = state.saving;
          copy.hidden = !state.saved || state.dirty || state.saving;
          status.textContent = problem || (state.dirty ? t.text("workbench.link.unsaved") : state.saved ? t.text("workbench.link.local") : t.text("workbench.link.first"));
        },
      });
    } catch { failed(t.text("workbench.link.unavailable")); }
  };

  const connect = async (tool: "remote" | "transfer" | "meeting", title: string) => {
    status.textContent = t.text("workbench.link.loading");
    content.inert = true;
    try {
      const entry = await molisWorkRequest<{ url: string; configured: boolean }>("/api/link-kit/" + tool, { body: {}, signal });
      if (signal.aborted) return;
      const url = new URL(entry.url);
      if (url.protocol !== "http:" || url.hostname !== "localhost" || !url.port ||
        url.href !== url.origin + "/controller/app?tool=" + tool) throw new Error("Unrecognized tool address");
      const launch = node("a", t.text("workbench.link.launch"), "mw-btn mw-btn--primary");
      launch.href = url.href;
      launch.target = "_blank";
      launch.rel = "noopener noreferrer";
      launch.dataset.sideLinks = "off";
      label.textContent = box.ariaLabel = title;
      status.textContent = "";
      const actions = node("footer");
      actions.append(button(t.text("common.control.back"), choices));
      if (entry.configured) actions.append(launch);
      content.replaceChildren(node("p", entry.configured ? t.text("workbench.link.scope") : t.text("workbench.link.no-service")));
      if (entry.configured && tool === "meeting") content.append(node("p", t.text("workbench.link.meeting-return")));
      content.append(actions);
      content.inert = false;
      actions.querySelector<HTMLElement>(entry.configured ? "a" : "button")?.focus();
    } catch { status.textContent = t.text("workbench.link.unavailable"); }
    finally { content.inert = false; }
  };

  function choices() {
    label.textContent = box.ariaLabel = t.text("workbench.link.tools");
    const row = (glyph: PluginIconName, name: string, hint: string, tool?: "remote" | "transfer" | "meeting") => {
      const item = node("button", "", "mw-menu__item");
      item.type = "button";
      item.dataset.linkTool = tool ?? "whiteboard";
      item.insertAdjacentHTML("beforeend", icon(glyph));
      const words = node("span", name);
      words.append(node("small", hint));
      item.append(words);
      item.addEventListener("click", () => { if (tool) void connect(tool, name); else void board(); });
      return item;
    };
    content.replaceChildren(
      row("edit", t.text("workbench.link.whiteboard"), t.text("workbench.link.local-board")),
      row("send", t.text("workbench.link.transfer"), t.text("workbench.link.files-only"), "transfer"),
      row("frame", t.text("workbench.link.remote"), t.text("workbench.link.permissions"), "remote"),
      row("mic", t.text("workbench.link.meeting"), t.text("workbench.link.join"), "meeting"),
    );
    content.querySelector("button")?.focus();
  }
  choices();
}

globalThis.molisWorkLinkKit = { open };
