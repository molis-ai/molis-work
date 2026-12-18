import type { RichTextOptions } from "@molis-ai/molis-work-plugin-sdk/rich-text";
import { citedLineRange, sourceList, sourcePreviews } from "@molis-ai/molis-work-plugin-sdk/ui";
import { el } from "../dom.js";
import type { Page } from "./page.js";
import { api, sessionPath } from "./request.js";
import type { RunView } from "./shapes.js";

/** A material the round gave a citation address, named so that two of one title can be told apart. */
interface CitedSource { readonly material_id: string; readonly anchor: string; readonly lines: number; readonly name: string }

/**
 * The materials a round's answer may cite, in the order the round addressed them (materials.ts `CodingCitation`). A title shared with
 * another source gains the end of its folder path, as far as tells them apart; a source with no path is told by its place instead.
 */
export function citedSources(page: Page, run: RunView): readonly CitedSource[] {
  const items = (run.round?.citations ?? []).map(cite => {
    const material = run.frozen.text_materials.find(item => item.material_id === cite.material_id), id = material?.subject?.kind === "workspace_file" ? material.subject.id : "";
    return { ...cite, title: material?.title ?? "", path: id ? id.slice(id.indexOf(":") + 1).split("/") : null };
  });
  return items.map((item, index) => {
    const peers = items.filter(other => other.title === item.title);
    if (peers.length === 1) return { ...item, name: item.title };
    if (!item.path || peers.some(peer => !peer.path)) return { ...item, name: page.readText("coding.citation.nth", { name: item.title, n: index + 1 }) };
    for (let depth = 2; depth <= item.path.length; depth++) {
      const end = item.path.slice(-depth).join("/");
      if (peers.every(peer => peer === item || peer.path!.slice(-depth).join("/") !== end)) return { ...item, name: end };
    }
    return { ...item, name: item.path.join("/") };
  });
}

/** How a round's answer is drawn so its links to cited lines become markers (SDK `renderRichText`). */
export function citationOptions(page: Page, run: RunView): RichTextOptions {
  const sources = citedSources(page, run);
  return sources.length ? { citations: { sources, label: cited => page.readText("coding.citation.line", { name: sources[cited.index]!.name, n: cited.line }) } } : {};
}

/**
 * The answer's markers and the list at its end (CUI-11). Each preview reads the source again through the round, with today's access, and
 * shows the cited lines; 「打开原件」 shows the whole text in the side panel at that line. Focus stays on the marker: the panel opens
 * beside the conversation without taking it, so the reading place and the marker are where the person left them.
 */
export function createCitations(page: Page) {
  const { lifetime, readText, s, turns } = page;
  const previews = sourcePreviews(turns, { loading: readText("coding.citation.loading"), open: readText("coding.citation.open"),
    close: readText("coding.citation.close"), failed: error => molisWorkRequest.text(error, readText("coding.citation.failed")) });
  lifetime.signal.addEventListener("abort", () => previews.dispose(), { once: true });

  function bind(trigger: HTMLElement, run: RunView, source: CitedSource, line?: number) {
    const session = s.current, where = line ? readText("coding.citation.line", { name: source.name, n: line }) : source.name;
    previews.bind(trigger, { title: source.name, available: () => s.current === session && trigger.isConnected, async read(signal) {
      const read = await api<{ title: string; text?: string; problem?: string }>(page, sessionPath(session, run.ref.run_id) + "/sources?material=" + encodeURIComponent(source.material_id), "GET", undefined, signal);
      if (read.problem !== undefined || read.text === undefined) return { location: where, problem: read.problem ?? readText("coding.citation.failed") };
      const text = read.text, mark = line ? citedLineRange(text, line) : undefined;
      if (line && (!mark || mark.start === mark.end)) return { location: where, problem: readText("coding.citation.changed") };
      return { location: where, excerpt: mark ? text.slice(mark.start, mark.end) : text, open: back => {
        document.dispatchEvent(new CustomEvent("molis:side-open", { detail: { tab: "files", focus: false,
          target: { preview: { title: source.name, meta: where, media_type: "text/plain", text, ...(mark ? { mark } : {}) } } }, cancelable: true }));
        back();
      } };
    } });
  }

  /** Binds the markers of one answer just drawn; a marker the round did not address stays plain text. */
  function markers(node: HTMLElement, run: RunView) {
    const sources = citedSources(page, run);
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
    sourceList(box, cited, citedSources(page, run).map(source => ({ name: source.name, preview: item => (bind(item, run, source), true) })),
      { cited: readText("coding.citation.cited"), attached: readText("coding.citation.attached"), jump: (name, count) => readText("coding.citation.jump", { name, count }) });
    return box;
  }
  return { markers, list, refresh: () => previews.refresh() };
}
export type Citations = ReturnType<typeof createCitations>;
