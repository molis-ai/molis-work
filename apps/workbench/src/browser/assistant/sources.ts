import type { AssistantMaterial, AssistantMaterialText } from "@molis-ai/molis-work-contracts/services/assistant";
import { linkSource, sourcePreviews } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Preview } from "../side-tools/files/types.js";
import { el, keyed } from "./stage.js";
import type { Api, Host, ReadText, Round, Session } from "./types.js";
import { workUrl } from "./work-stream.js";

type Material = Pick<AssistantMaterial, "kind" | "title"> & Partial<AssistantMaterial>;
type Reading = { image?: { media_type: string; data: string }; material?: AssistantMaterialText };

/** Walk the original UTF-16 offsets. A CRLF belongs to neither adjacent line. */
function lineRange(text: string, line: number) {
  let start = 0, current = 1;
  for (const gap of text.matchAll(/\r\n?|\n/g)) {
    if (current === line) return { start, end: gap.index };
    current++; start = gap.index + gap[0].length;
  }
  if (current === line) return { start, end: text.length };
}

export function answerSources(thread: HTMLElement, session: Session, host: Host, api: Api, t: ReadText, release: () => void) {
  const previews = sourcePreviews(thread, { loading: t("workbench.assistant-source.loading"), open: t("workbench.assistant-source.open"),
    close: t("workbench.assistant-source.close"), failed: error => molisWorkRequest.text(error, t("workbench.assistant-source.failed")), onReading: release });
  let side: AbortController | undefined;
  const reset = () => { previews.dismiss(); side?.abort(); side = undefined; };
  const version = (item: Material, index: number) => item.object?.version !== undefined
    ? t("workbench.assistant-source.version", { version: String(item.object.version) })
    : t("workbench.assistant-source.attachment", { n: index + 1 });
  const location = (item: Material, index: number, line?: number) => {
    const edition = version(item, index);
    return line ? t("workbench.assistant-source.line", { edition, n: line }) : edition;
  };

  function reader(item: Material, title: string, run?: string, line?: number) {
    const work = session.view?.work;
    if (!work || !item.material_id || item.expired || item.kind === "method" || item.kind === "capability") return;
    const suffix = "/materials/" + encodeURIComponent(item.material_id);
    const url = (part = "") => workUrl(work, session, host.route, suffix + part) + (run ? "?run=" + encodeURIComponent(run) : "");
    const read = async (signal: AbortSignal): Promise<Preview> => {
      const { image, material } = await api<Reading>(suffix, "GET", undefined, url(item.kind === "image" ? "/image" : ""), signal);
      signal.throwIfAborted();
      if (image) return { title, media_type: image.media_type, url: "data:" + image.media_type + ";base64," + image.data };
      if (typeof material?.text !== "string") return { title, problem: t("workbench.assistant-conversation.material-has-no-text-preview") };
      const mark = line ? lineRange(material.text, line) : undefined;
      if (line && (!mark || mark.start === mark.end)) return { title, problem: t("workbench.assistant-source.changed") };
      return { title, text: material.text, media_type: "text/plain", truncated: material.truncated, source_url: material.url, mark,
        url: material.original_available ? url("/original") : undefined };
    };
    function open(preview: Preview, back: () => void, trigger?: HTMLElement) {
      if (work?.work_id !== session.curId || trigger && !trigger.isConnected) return;
      release();
      side?.abort();
      const { signal } = side = new AbortController();
      const top = trigger?.getBoundingClientRect().top;
      // Other blocks can stay open beside Files. Only put away a reader we opened ourselves.
      const wasOpen = document.querySelector<HTMLElement>('[data-side-block="files"]:not([data-folded])')?.checkVisibility();
      const origin = { signal, back() {
        if (signal.aborted || session.curId !== work?.work_id) return;
        if (!wasOpen && document.body.dataset.sideOpen === "true") {
          document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "files", close: true } }));
        }
        requestAnimationFrame(() => {
          if (signal.aborted || session.curId !== work?.work_id) return;
          if (trigger?.isConnected && top !== undefined) thread.scrollTop += trigger.getBoundingClientRect().top - top;
          back();
        });
      } };
      const event = new CustomEvent("molis:side-open", { detail: { tab: "files", focus: false, target: { preview: { ...preview, origin } } }, cancelable: true });
      if (document.dispatchEvent(event)) { side.abort(); host.showToast?.(t("workbench.assistant-source.unavailable"), true); }
    }
    return { read, open };
  }

  const bind = (trigger: HTMLElement, item: Material, run: string, index: number, line?: number) => {
    const source = reader(item, item.title, run, line);
    if (!source) return false;
    const where = location(item, index, line);
    trigger.setAttribute("aria-label", t("workbench.assistant-source.marker", { name: item.title, where }));
    previews.bind(trigger, { title: item.title, async read(signal) {
      const preview = await source.read(signal);
      if (preview.problem) return { problem: preview.problem, location: where };
      const { text, mark } = preview;
      return { location: where, excerpt: mark ? text?.slice(mark.start, mark.end) : text,
        open: (back) => source.open({ ...preview, meta: where }, back, trigger) };
    } });
    return true;
  };
  const readBack = (material: Material, title: string, run?: string) => {
    const source = reader(material, title, run);
    if (!source) return null;
    return async () => {
      side?.abort();
      const controller = side = new AbortController();
      const trigger = document.activeElement as HTMLElement | null;
      try {
        const preview = await source.read(controller.signal);
        if (!controller.signal.aborted) source.open(preview, () => trigger?.focus({ preventScroll: true }), trigger ?? undefined);
      } catch (error) { if (!controller.signal.aborted) host.showToast?.(error, true); }
    };
  };

  /** Copy the rendered words for an annotated answer. Only the projection's
   * own controls stay out of the clipboard. The original Markdown stays with
   * the turn, including any identical-looking examples in fenced code. */
  function copy(bubble: HTMLElement) {
    if (!bubble.querySelector(".mw-citation")) return bubble.dataset.text || "";
    bubble.setAttribute("data-copy-words", "");
    try { return bubble.innerText; }
    finally { bubble.removeAttribute("data-copy-words"); }
  }

  function markers(bubble: HTMLElement, round: Round) {
    for (const marker of bubble.querySelectorAll<HTMLElement>(".mw-citation:not([data-mw-source])")) {
      const index = Number(marker.dataset.sourceIndex), item = round.materials[index];
      if (item?.citation) bind(marker, item, round.run_id, index, Number(marker.dataset.sourceLine));
    }
  }
  // Build the source list only once the reply settles. During streaming the
  // line markers themselves already work, including in sealed paragraphs.
  const listed = new WeakMap<HTMLElement, string>();
  function list(bubble: HTMLElement, round: Round, key: string, live: boolean) {
    const parent = bubble.parentElement!;
    const old = Array.from(parent.children).find(child => (child as HTMLElement).dataset.entry === key) as HTMLDetailsElement | undefined;
    if (old && listed.get(old) === bubble.dataset.text) return old;
    const links = !live && Array.from(bubble.querySelectorAll<HTMLElement>(".mw-citation[data-mw-source]"));
    if (!links || !links.length) { old?.remove(); return; }
    const box = old ?? keyed(parent, "data-entry", key, () => el("details", "assistant-sources"));
    listed.set(box, bubble.dataset.text!);
    box.replaceChildren(el("summary", "", t("workbench.assistant-source.cited")));
    const attached = el("div", "assistant-source-attachments");
    for (const [index, item] of round.materials.entries()) {
      if (item.kind === "method" || item.kind === "capability") continue;
      const claims = links.flatMap(marker => Number(marker.dataset.sourceIndex) === index && marker.previousElementSibling
        ? [{ marker, text: [marker.previousElementSibling as HTMLElement] }] : []);
      const name = t("workbench.assistant-source.marker", { name: item.title, where: version(item, index) });
      const button = el("button", "assistant-attachment", name);
      button.type = "button";
      if (claims.length) {
        button.setAttribute("aria-label", t("workbench.assistant-source.jump", { name, count: claims.length }));
        linkSource(button, claims);
        box.append(button);
      } else if (bind(button, item, round.run_id, index)) attached.append(button);
    }
    if (attached.childElementCount) { attached.prepend(t("workbench.assistant-source.attached")); box.append(attached); }
    return box;
  }
  return { bind, readBack, markers, list, copy, reset, dispose() { reset(); previews.dispose(); } };
}
