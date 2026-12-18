import { assistantMaterialVersion, type AssistantMaterial, type AssistantMaterialText } from "@molis-ai/molis-work-contracts/services/assistant";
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
  let side: { controller: AbortController; available(): boolean } | undefined;
  function closeSide() { side?.controller.abort(); side = undefined; }
  const reset = () => { previews.dismiss(); closeSide(); };
  function refresh() {
    previews.refresh();
    if (side && !side.available()) closeSide();
  }
  const location = (round: Round, index: number, line?: number) => {
    const version = assistantMaterialVersion(round.materials, index);
    const edition = version !== undefined ? t("workbench.assistant-source.version", { version })
      : t("workbench.assistant-source.attachment", { n: index + 1 });
    return line ? t("workbench.assistant-source.line", { edition, n: line }) : edition;
  };

  function reader(item: Material, title: string, run?: string, line?: number) {
    const work = session.view?.work;
    if (!work || !item.material_id || item.expired || item.kind === "method" || item.kind === "capability") return;
    // A later snapshot can withdraw one edition while keeping the conversation open.
    const available = () => work.work_id === session.curId && (!run || !!session.view?.rounds.find(round => round.run_id === run)
      ?.materials.some(other => other.material_id === item.material_id && !other.expired && other.citation?.anchor === item.citation?.anchor
        && other.object?.version === item.object?.version));
    function start() {
      closeSide();
      const controller = new AbortController();
      side = { controller, available };
      return controller.signal;
    }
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
      if (!available() || trigger && !trigger.isConnected) return;
      release();
      const signal = start();
      const top = trigger?.getBoundingClientRect().top;
      const origin = { signal, back() {
        if (signal.aborted || session.curId !== work?.work_id) return;
        requestAnimationFrame(() => {
          if (signal.aborted || session.curId !== work?.work_id) return;
          if (trigger?.isConnected && top !== undefined) thread.scrollTop += trigger.getBoundingClientRect().top - top;
          back();
        });
      } };
      const event = new CustomEvent("molis:side-open", { detail: { tab: "files", focus: false, target: { preview: { ...preview, origin } } }, cancelable: true });
      if (document.dispatchEvent(event)) { closeSide(); host.showToast?.(t("workbench.assistant-source.unavailable"), true); }
    }
    return { read, open, start, available };
  }

  const bind = (trigger: HTMLElement, round: Round, index: number, line?: number) => {
    const item = round.materials[index];
    const source = reader(item, item.title, round.run_id, line);
    if (!source) return false;
    const where = location(round, index, line);
    trigger.setAttribute("aria-label", t("workbench.assistant-source.marker", { name: item.title, where }));
    previews.bind(trigger, { title: item.title, available: source.available, async read(signal) {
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
      if (!source.available()) return;
      const signal = source.start();
      const trigger = document.activeElement as HTMLElement | null;
      try {
        const preview = await source.read(signal);
        if (!signal.aborted) source.open(preview, () => trigger?.focus({ preventScroll: true }), trigger ?? undefined);
      } catch (error) { if (!signal.aborted) host.showToast?.(error, true); }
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

  function markers(bubble: HTMLElement, round: Round, refresh = false) {
    for (const marker of bubble.querySelectorAll<HTMLElement>(refresh ? ".mw-citation" : ".mw-citation:not([data-mw-source])")) {
      const index = Number(marker.dataset.sourceIndex), item = round.materials[index];
      if (item?.citation) bind(marker, round, index, Number(marker.dataset.sourceLine));
    }
  }
  // Build the source list only once the reply settles. During streaming the
  // line markers themselves already work, including in sealed paragraphs.
  function list(bubble: HTMLElement, round: Round, key: string, live: boolean, changed: boolean) {
    const parent = bubble.parentElement!;
    const old = Array.from(parent.children).find(child => (child as HTMLElement).dataset.entry === key) as HTMLDetailsElement | undefined;
    if (old && !changed && !live) return old;
    const links = !live && Array.from(bubble.querySelectorAll<HTMLElement>(".mw-citation[data-mw-source]"));
    if (!links || !links.length) { old?.remove(); return; }
    const box = old ?? keyed(parent, "data-entry", key, () => el("details", "assistant-sources"));
    box.replaceChildren(el("summary", "", t("workbench.assistant-source.cited")));
    const attached = el("div", "assistant-source-attachments");
    for (const [index, item] of round.materials.entries()) {
      if (item.kind === "method" || item.kind === "capability") continue;
      const claims = links.flatMap(marker => Number(marker.dataset.sourceIndex) === index && marker.previousElementSibling
        ? [{ marker, text: [marker.previousElementSibling as HTMLElement] }] : []);
      const name = t("workbench.assistant-source.marker", { name: item.title, where: location(round, index) });
      const button = el("button", "assistant-attachment", name);
      button.type = "button";
      if (claims.length) {
        button.setAttribute("aria-label", t("workbench.assistant-source.jump", { name, count: claims.length }));
        linkSource(button, claims);
        box.append(button);
      } else if (bind(button, round, index)) attached.append(button);
    }
    if (attached.childElementCount) { attached.prepend(t("workbench.assistant-source.attached")); box.append(attached); }
    return box;
  }
  return { bind, readBack, markers, list, copy, reset, refresh, dispose() { reset(); previews.dispose(); } };
}
