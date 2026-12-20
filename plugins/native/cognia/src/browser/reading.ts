import { escapeHtml as esc } from "@molis-ai/molis-work-plugin-sdk/ui";
import { canEditMaterial } from "../types.js";
import { button } from "./dom.js";
import { ROLE_KEY, sourceDisplayName } from "./labels.js";
import { renderBody, renderReferences } from "./markdown.js";
import { q, tx, type CogniaPage } from "./page.js";
import { libraryUrl } from "./request.js";
import type { Detail, Link } from "./types.js";

const uiText = globalThis.t;

/** Tells the resident Assistant what the page shows: this page, and the material open in the reader if there is one. */
export function publishContext(page: CogniaPage): void {
  const { cur } = page;
  const context: Record<string, unknown> = { plugin_id: page.host.pluginId, surface_title: uiText.text("cognia.directory.name") };
  if (cur) context.object = { kind: "cognia_material", id: cur.id, version: cur.revision, title: cur.title };
  page.root.setAttribute("data-assistant-context", JSON.stringify(context));
}

/** Closes the reader and gives the list back its place; focus goes to the row the person came from. */
export function fold(page: CogniaPage): void {
  page.opening?.abort();
  if (!page.cur) return;
  const { id } = page.cur;
  page.cur = null;
  publishContext(page);
  page.root.dataset.expanded = "false";
  q(page, "[data-cognia-workspace]").hidden = true;
  const directory = q(page, "[data-cognia=directory]");
  directory.scrollTop = page.listScroll;
  const target = page.listFocus?.isConnected && directory.contains(page.listFocus)
    ? page.listFocus : directory.querySelector<HTMLElement>(`[data-cognia-id="${CSS.escape(id)}"]`);
  (target ?? q(page, "[data-cognia-search]")).focus({ preventScroll: true });
}

const linkNote = (page: CogniaPage, link: Link): string =>
  tx(page, link.status === "ambiguous" ? "cognia.link.ambiguous" : link.status === "unsafe" ? "cognia.link.unsafe" : "cognia.link.missing");

// C-05: allow only http(s) and mailto external link schemes.
const SAFE_EXTERNAL_LINK = /^(?:https?:|mailto:)/i;

function outgoingLinks(page: CogniaPage, outgoing: readonly Link[]): string {
  return outgoing.map((link) => {
    if (link.status === "resolved") return button(link.label, "link", `data-id="${esc(link.material_id)}"`);
    if (link.status === "external") {
      const target = link.target.trim();
      if (SAFE_EXTERNAL_LINK.test(target)) {
        return `<p>${esc(link.label)} · <a href="${esc(target)}" target="_blank" rel="noopener noreferrer">${esc(link.target)}</a></p>`;
      }
      return `<p>${esc(link.label)} · ${tx(page, "cognia.link.unsafe")}</p>`;
    }
    return `<p>${esc(link.label)} · ${linkNote(page, link)}</p>`;
  }).join("");
}

function readingHtml(page: CogniaPage, data: Detail): string {
  const { material } = data;
  const matchedSource = page.state.sources.find((s) => s.id === material.source_id);
  const source = matchedSource ? sourceDisplayName(matchedSource) : "";
  const text = data.json_invalid ? material.body : material.body.replace(material.frontmatter, "");
  const body = material.role === "attachment" ? `<p>${tx(page, "cognia.reading.attachment-note")}</p>` : renderBody(text, data, data.references, data.outgoing);
  const none = `<p>${tx(page, "cognia.reading.no-links")}</p>`;
  const incoming = data.incoming.map((m) => button(m.title, "link", `data-id="${esc(m.id)}"`)).join("");
  return `<div class="cognia-provenance"><p>${esc(source)} / ${esc(material.path)}</p><p>${tx(page, ROLE_KEY[material.role])} · v${material.revision}${material.edited ? ` · ${tx(page, "cognia.reading.edited")}` : ""} · ${esc(material.tags.map((tag) => "#" + tag).join(" "))}</p></div>`
    + (material.source_id === "knowledge" && !data.references.length ? `<p class="cognia-hint">${tx(page, "cognia.draft.uncited")}</p>` : "")
    + `<article class="cognia-body">${body}</article>`
    + (data.json_invalid ? "" : `<details><summary>${tx(page, "cognia.reading.view-raw")}</summary><pre class="cognia-raw">${esc(material.body)}</pre></details>`)
    + renderReferences(data.references, uiText.text)
    + `<section class="cognia-relations"><h3>${tx(page, "cognia.reading.outgoing")}</h3>${outgoingLinks(page, data.outgoing) || none}<h3>${tx(page, "cognia.reading.backlinks")}</h3>${incoming || none}</section>`;
}

export function readMaterial(page: CogniaPage, id: string, revision?: string | number, signal?: AbortSignal): Promise<Detail> {
  return page.api<Detail>("/materials/" + encodeURIComponent(id) + (revision ? "?revision=" + encodeURIComponent(String(revision)) : ""), undefined, signal);
}

/** Opens a material (one fixed version when `revision` is given). Only the one opened last takes the reader: an earlier one, or folding, answered late does not. */
export async function openMaterial(page: CogniaPage, id: string, revision?: string | number,
  { refresh, quiet, listReady }: { refresh?: AbortSignal; quiet?: boolean; listReady?: Promise<void> } = {}): Promise<void> {
  page.opening?.abort();
  const opening = new AbortController();
  page.opening = opening;
  const signal = AbortSignal.any([opening.signal, page.host.scope.signal, ...(refresh ? [refresh] : [])]);
  // A quiet restore yields to interaction in this frame, even after its read has started.
  const stop = (event: Event) => { if (event.isTrusted) opening.abort(); };
  if (quiet) {
    document.addEventListener("pointerdown", stop, true);
    document.addEventListener("keydown", stop, true);
  }
  let data: Detail;
  try {
    // Claim the reader before waiting for the post-save list. Back or a newer choice cancels this opening.
    if (listReady) {
      await listReady;
      if (signal.aborted) return;
    }
    data = await readMaterial(page, id, revision, signal);
  } catch (error) {
    if (signal.aborted || page.dialog.open) return;
    throw error;
  } finally {
    if (page.opening === opening) page.opening = undefined;
    if (quiet) {
      document.removeEventListener("pointerdown", stop, true);
      document.removeEventListener("keydown", stop, true);
    }
  }
  if (signal.aborted || page.dialog.open) return;
  showMaterial(page, data, revision, !!refresh);
}

export function showMaterial(page: CogniaPage, data: Detail, revision?: string | number, refresh = false): void {
  page.fixedRevision = revision;
  const material = data.material;
  page.cur = material;
  publishContext(page);
  const directory = q(page, "[data-cognia=directory]");
  if (page.root.dataset.expanded !== "true") {
    page.listFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    page.listScroll = directory.scrollTop;
  }
  page.root.dataset.expanded = "true";
  q(page, "[data-cognia-workspace]").hidden = false;
  const heading = q(page, "[data-cognia-heading]");
  heading.textContent = material.title;
  q<HTMLAnchorElement>(page, "[data-cognia-download]").href = libraryUrl(page.host, `/materials/${encodeURIComponent(material.id)}/download?revision=${material.revision}`);
  q(page, '[data-cognia-action="edit-material"]').hidden = !!revision || !canEditMaterial(material);
  q(page, '[data-cognia-action="delete-material"]').hidden = !!revision;
  const reading = q(page, "[data-cognia-reading]");
  reading.innerHTML = readingHtml(page, data);
  if (refresh) return;
  reading.scrollTop = 0;
  heading.setAttribute("tabindex", "-1");
  if (document.hasFocus()) heading.focus();
}
