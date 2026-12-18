import type { RichTextOptions } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { citedLineRange, sourceList, sourcePreviews } from "@molis-ai/molis-work-plugin-sdk/ui";
import { el } from "../dom.js";
import { materialLabels } from "../../material-labels.js";
import type { Page } from "./page.js";
import { api, sessionPath } from "./request.js";
import type { RunView } from "./shapes.js";

/** A material the round gave a citation address, named so that two of one title can be told apart. */
interface CitedSource { readonly material_id: string; readonly anchor: string; readonly lines: number; readonly name: string }

/** The materials a round's answer may cite, in the order the round addressed them (materials.ts `CodingCitation`), named as the round names them. */
export function citedSources(run: RunView): readonly CitedSource[] {
  const materials = run.frozen.text_materials, names = materialLabels(materials);
  return (run.round?.citations ?? []).map(cite => {
    const at = materials.findIndex(item => item.material_id === cite.material_id);
    return { ...cite, name: names[at] ?? materials[at]?.title ?? "" };
  });
}

/** How a round's answer is drawn so its links to cited lines become markers (SDK `renderRichText`). */
export function citationOptions(page: Page, run: RunView): RichTextOptions {
  const sources = citedSources(run);
  return sources.length ? { citations: { sources, label: cited => page.readText("coding.citation.line", { name: sources[cited.index]!.name, n: cited.line }) } } : {};
}

/**
 * The answer's markers and the list at its end (CUI-11). Each preview reads the source again through the round, with today's access, and
 * shows the cited lines; 「打开原件」 shows the whole text in the side panel at that line. The panel's 返回 or closing it brings the
 * sentence back where it was in the conversation and focus back to its marker. Moving to another conversation, or a later read refused,
 * takes the original back out of the panel.
 */
export function createCitations(page: Page) {
  const { lifetime, readText, s, turns } = page;
  const previews = sourcePreviews(turns, { loading: readText("coding.citation.loading"), open: readText("coding.citation.open"),
    close: readText("coding.citation.close"), failed: error => molisWorkRequest.text(error, readText("coding.citation.failed")) });
  /** The original shown in the side panel, while this page reads it there. */
  let reading: { controller: AbortController; session: string; material: string } | undefined;
  const endReading = () => { reading?.controller.abort(); reading = undefined; };
  lifetime.signal.addEventListener("abort", () => { endReading(); previews.dispose(); }, { once: true });

  /** Hands the side panel the whole original at the cited line; the panel's way back restores the sentence and its marker. */
  function openOriginal(trigger: HTMLElement, session: string, source: CitedSource, preview: object) {
    endReading();
    const controller = new AbortController(), top = trigger.getBoundingClientRect().top;
    reading = { controller, session, material: source.material_id };
    const back = () => requestAnimationFrame(() => {
      if (controller.signal.aborted || s.current !== session || !trigger.isConnected) return;
      // Read back, the conversation no longer follows the newest line: what arrived meanwhile stays below.
      s.follow.release();
      turns.scrollTop += trigger.getBoundingClientRect().top - top;
      trigger.focus({ preventScroll: true });
    });
    controller.signal.addEventListener("abort", () => { if (reading?.controller === controller) reading = undefined; }, { once: true });
    document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "files", focus: false,
      target: { preview: { ...preview, origin: { signal: controller.signal, back } } } }, cancelable: true }));
  }

  function bind(trigger: HTMLElement, run: RunView, source: CitedSource, line?: number) {
    // The card and the side panel are titled with the source's name; under it only the line, so the name is said once.
    const session = s.current, where = line ? readText("coding.citation.at", { n: line }) : undefined;
    previews.bind(trigger, { title: source.name, available: () => s.current === session && trigger.isConnected, async read(signal) {
      const read = await api<{ title: string; text?: string; truncated?: boolean; problem?: string }>(page,
        sessionPath(session, run.ref.run_id) + "/sources?material=" + encodeURIComponent(source.material_id), "GET", undefined, signal);
      if (read.problem !== undefined || read.text === undefined) {
        // What can no longer be read is no longer shown beside the conversation either.
        if (reading?.material === source.material_id) endReading();
        return { ...(where ? { location: where } : {}), problem: read.problem ?? readText("coding.citation.failed") };
      }
      const text = read.text, mark = line ? citedLineRange(text, line) : undefined;
      if (line && (!mark || mark.start === mark.end)) return { ...(where ? { location: where } : {}), problem: readText("coding.citation.changed") };
      return { ...(where ? { location: where } : {}), excerpt: mark ? text.slice(mark.start, mark.end) : text, open: back => {
        openOriginal(trigger, session, source, { title: source.name, ...(where ? { meta: where } : {}), media_type: "text/plain", text,
          truncated: read.truncated === true, ...(mark ? { mark } : {}) });
        back();
      } };
    } });
  }

  /** Binds the markers of one answer just drawn; a marker the round did not address stays plain text. */
  function markers(node: HTMLElement, run: RunView) {
    const sources = citedSources(run);
    for (const marker of node.querySelectorAll<HTMLElement>(".mw-citation:not([data-mw-source])")) {
      const source = sources[Number(marker.dataset.sourceIndex)];
      if (source) bind(marker, run, source, Number(marker.dataset.sourceLine));
    }
  }

  /** The markers each list was made from: a list is made again only when its answer was drawn again. */
  const madeFrom = new WeakMap<HTMLElement, readonly HTMLElement[]>();
  /** The list after a finished round's answer, from all its parts: what it cites, leading to each claim; what was only attached, apart. */
  function list(block: HTMLElement, answers: readonly HTMLElement[], run: RunView): HTMLElement | null {
    const found = block.querySelector<HTMLElement>(":scope > .coding-sources");
    const cited = answers.flatMap(answer => [...answer.querySelectorAll<HTMLElement>(".mw-citation[data-mw-source]")]);
    if (!cited.length) { found?.remove(); return null; }
    const before = found && madeFrom.get(found);
    if (before && before.length === cited.length && before.every((marker, at) => marker === cited[at])) return found;
    const box = found ?? el("details", "", "coding-sources");
    madeFrom.set(box, cited);
    sourceList(box, cited, citedSources(run).map(source => ({ name: source.name, preview: item => (bind(item, run, source), true) })),
      { cited: readText("coding.citation.cited"), attached: readText("coding.citation.attached"), jump: (name, count) => readText("coding.citation.jump", { name, count }) });
    return box;
  }
  /** Leaving the conversation: its preview closes and its original goes out of the side panel. */
  function leave() { previews.dismiss(); endReading(); }
  return { markers, list, leave, refresh: () => previews.refresh() };
}
export type Citations = ReturnType<typeof createCitations>;
