import { workflowStartPage } from "@molis-ai/molis-work-plugin-sdk";
import { createHash } from "node:crypto";
import { bindWorkflowContentHandlers, defineWorkflowContentActions } from "@molis-ai/molis-work-contracts/platform/actions";
import type { WorkflowPicture } from "@molis-ai/molis-work-contracts/platform/actions";
import { safeExternalHref } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createPagesDocument } from "./action-schema.js";
import type { PagesStores } from "./store.js";
import { PAGES_SUBJECT_KIND } from "./store-support.js";
import { nodeFromUnknown, pagesNodeJSON } from "./schema.js";
import { nodesToMarkdown } from "./markdown.js";
import { blocksFromMarkdown } from "./written-markdown.js";
import { dataPicture, isPictureRef } from "./picture-refs.js";
import { readPagesText as localized, safePagesImageSrc } from "./schema-attrs.js";

const content = defineWorkflowContentActions({ id: "pages", title: "Pages", icon: "note", create: { title: "文档", title_text: { key: "pages.create.kind-title" } }, subject_kind: PAGES_SUBJECT_KIND, pictures: true,
  read_permissions: ["pages:read"], write_permissions: ["pages:write"] });
// The write itself reports the documents it committed (`createPagesChanges`).
const made = { invalidates: [], result_subject: { id: "subject.id" } } as const;
export const pagesContentActions = { ...content, receive: { ...content.receive, action: { ...content.receive.action, ...made } },
  create: { ...content.create!, action: { ...content.create!.action, ...made } } };

/** The content protocol over Pages' own library: whoever may ask one of these needs no other action of Pages for it (decision 119 ⑦). */
export function createPagesContentHandlers({ read, write }: Pick<PagesStores, "read" | "write">) {
  const ref = (page: { id: string; title: string }) => ({ subject: { kind: PAGES_SUBJECT_KIND, id: page.id }, title: page.title });
  return bindWorkflowContentHandlers(pagesContentActions, {
    list: (request, caller) => workflowStartPage(read(store => store.list()).map(doc => ({ item_id: doc.id, title: doc.title, caption: "Pages", at: doc.updated_at })), request, 100, caller),
    read: ({ item_id }) => {
      const page = read(store => store.get(item_id));
      const nodes: Array<Parameters<typeof nodesToMarkdown>[0][number]> = [];
      nodeFromUnknown(page.body).forEach(node => { nodes.push(node); });
      return { title: page.title, body: nodesToMarkdown(nodes).trim(), source: "Pages" };
    },
    pictures: ({ item_id }) => {
      const page = read(store => store.get(item_id)), pictures: WorkflowPicture[] = [];
      let linked = 0;
      const shown: Array<{ readonly src: string; readonly alt: string }> = [];
      nodeFromUnknown(page.body).descendants(node => {
        const src = node.type.name === "image" ? safePagesImageSrc(node.attrs.src) : "";
        if (src) shown.push({ src, alt: String(node.attrs.alt ?? "") });
      });
      for (const { src, alt } of shown) {
        // One that is not here any more is counted with those shown from an address: the others are still handed over.
        const held = !isPictureRef(src) ? dataPicture(src) : read(store => store.missingPictures([src]).length ? null : store.pictureContent(src));
        if (held) pictures.push({ alt, media_type: held.media_type, data: held.base64 });
        else linked += 1;
      }
      return { title: page.title, pictures, linked };
    },
    create: async ({ title, request_id }) => ref(await write(store => createPagesDocument(store, { title }, request_id).document)),
    receive: async input => {
      // Only an address a person can open: the platform's own marks which object it came from, for a station that keeps one record per source.
      const source = input.url && safeExternalHref(input.url) && !input.body.includes(input.url)
        ? `\n${input.source
          ? localized("pages.content.source-named", "Source: {source} {url}", { source: input.source, url: input.url })
          : localized("pages.content.source-url", "Source: {url}", { url: input.url })}`
        : "";
      const markdown = [input.body, source].filter(Boolean).join("\n");
      const blocks = blocksFromMarkdown(markdown);
      const body = { type: "doc" as const, content: blocks ? blocks.map(pagesNodeJSON)
        : markdown.split(/\n\n+/).map(text => ({ type: "paragraph", content: [{ type: "text", text }] })) };
      // One delivery is one document: a retried handoff returns the original page and keeps later edits.
      const documents = [{ title: input.title.trim(), body }];
      const request_hash = createHash("sha256").update(JSON.stringify(documents)).digest("hex");
      return ref((await write(store => store.importDocuments({ request_id: input.request_id, request_hash, documents })))[0]!);
    },
  });
}
