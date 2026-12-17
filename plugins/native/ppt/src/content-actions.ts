import { t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { workflowStartPage } from "@molis-ai/molis-work-plugin-sdk";
import { afterWrite, indexedTopics, notifyingWrite, refreshMetadata } from "./refresh.js";
import { bindWorkflowContentHandlers, defineWorkflowContentActions, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { PPT_SUBJECT_KIND, type PptOutline } from "./contract.js";
import { pptErrors } from "./error.js";
import type { PptStores } from "./store.js";

/** A deck is a workflow content station: it hands its outline on as Markdown and turns Markdown it receives into slides. */
const station = defineWorkflowContentActions({ id: "ppt", title: "演示稿", icon: "image", create: { title: "演示稿", title_text: { key: "ppt.create.kind-title" } }, subject_kind: PPT_SUBJECT_KIND,
  read_permissions: ["ppt:read"], write_permissions: ["ppt:read", "ppt:write"] });
export const pptContentActions = {
  ...station,
  receive: refreshMetadata(station.receive, afterWrite),
  create: refreshMetadata(station.create!, { invalidates: indexedTopics, result_subject: { id: "subject.id" } }),
};

/** The deck as an outline: one `##` per slide, its bullets, notes as a quote. */
export function pptMarkdown(record: PptOutline & { description: string }): string {
  const lines = [`# ${record.title}`];
  if (record.description) lines.push("", record.description);
  for (const slide of record.slides) {
    lines.push("", `## ${slide.title}`);
    for (const bullet of slide.bullets) lines.push(`- ${bullet}`);
    if (slide.notes) lines.push("", ...slide.notes.split(/\r?\n/u).map(line => `> ${line}`));
  }
  return lines.join("\n") + "\n";
}

/**
 * Slides from an outline someone hands over (a document, a spark): `#`/`##` headings start slides, list items and
 * short lines become bullets, quotes become speaker notes. Without headings, paragraphs are grouped six bullets a slide.
 * Only the line's own marker (heading `#`, list `-`/`1.`, task `[ ]`, quote `>`) is read as structure; the text after it is kept as written.
 * The title is the outline's `#` heading, else `fallbackTitle`; empty when neither has one, and the store then names the deck as untitled.
 */
export function slidesFromMarkdown(markdown: string, fallbackTitle = ""): PptOutline {
  const clean = (value: string) => value.trim();
  const lines = markdown.replace(/\r\n?/gu, "\n").split("\n");
  let title = "";
  const slides: { title: string; bullets: string[]; notes: string[]; headed: boolean }[] = [];
  let current: { title: string; bullets: string[]; notes: string[]; headed: boolean } | null = null;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const heading = /^(#{1,3})(?:\s+(.*))?$/u.exec(line);
    if (heading) {
      const text = clean(heading[2] ?? "");
      if (heading[1] === "#" && !title && !slides.length) { title = text; continue; }
      current = { title: text, bullets: [], notes: [], headed: true };
      slides.push(current);
      continue;
    }
    if (!current) { current = { title: "", bullets: [], notes: [], headed: false }; slides.push(current); }
    if (line.startsWith(">")) { current.notes.push(clean(line.replace(/^>\s?/u, ""))); continue; }
    const bullet = clean(line.replace(/^([-*+]|\d+[.)])\s+/u, "").replace(/^\[[ xX]\]\s+/u, ""));
    if (!bullet) continue;
    if (!current.headed && current.bullets.length >= 6) { current = { title: "", bullets: [], notes: [], headed: false }; slides.push(current); }
    current.bullets.push(bullet);
  }
  const chosen = slides.filter(slide => slide.title || slide.bullets.length || slide.notes.length);
  if (!chosen.length) throw pptErrors.invalid("Outline source has no slide content", { key: "ppt.outline.empty-text" });
  return { title: title || fallbackTitle,
    slides: chosen.map(slide => ({ title: slide.title, bullets: slide.bullets, notes: slide.notes.join("\n") })) };
}

export function createPptContentHandlers(stores: PptStores): ActionHandlerBinding[] {
  const receive = notifyingWrite(stores);
  return bindWorkflowContentHandlers(pptContentActions, {
    list: (request, caller) => stores.read(store => workflowStartPage(store.list().map(deck => ({ item_id: deck.id, title: deck.title || t.text("ppt.deck.untitled"), caption: t.text("ppt.slides.count", { count: deck.slides.length }), at: deck.updated_at })), request, 100, caller)),
    read: ({ item_id }) => stores.read(store => { const deck = store.get(item_id); return { title: deck.title || t.text("ppt.deck.untitled"), body: pptMarkdown(deck), source: t.text("ppt.create.kind-title") }; }),
    receive: ({ title, body, request_id }, caller) => receive(caller, store => {
      const outline = slidesFromMarkdown(body, title);
      const deck = store.receive(request_id, outline.title, outline.slides);
      return { subject: { kind: PPT_SUBJECT_KIND, id: deck.id }, title: deck.title || t.text("ppt.deck.untitled") };
    }),
    create: ({ title, request_id }, caller) => stores.write(caller, store => { const deck = store.createOnce(title, request_id); return { subject: { kind: PPT_SUBJECT_KIND, id: deck.id }, title: deck.title || t.text("ppt.deck.untitled") }; }),
  });
}
